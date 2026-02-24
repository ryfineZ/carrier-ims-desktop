import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./App.css";

interface AdbEnvironment {
  available: boolean;
  adbPath: string;
  version: string;
  note: string;
}

interface DeviceInfo {
  serial: string;
  state: string;
  model: string;
  product: string;
  transportId: string;
}

interface BundledApkStatus {
  target: string;
  fileName: string;
  exists: boolean;
  resolvedPath: string;
}

interface InstallResult {
  target: string;
  packageName: string;
  apkPath: string;
  success: boolean;
  summary: string;
  output: string;
  hint: string;
}

interface PackageDiagnosis {
  packageName: string;
  installedOnUsers: number[];
  summaryLines: string[];
}

interface CleanupEntry {
  userId: number;
  success: boolean;
  output: string;
}

interface CleanupResult {
  packageName: string;
  entries: CleanupEntry[];
}

type TargetKey = "carrier" | "shizuku";
type MessageType = "success" | "error" | "info";
type BusyAction = "sync" | "install-carrier" | "install-shizuku" | "repair" | null;

const APP_VERSION = "0.1.0";

const TARGET_META: Record<TargetKey, { label: string; packageName: string }> = {
  carrier: {
    label: "Carrier IMS",
    packageName: "io.github.vvb2060.ims.mod",
  },
  shizuku: {
    label: "Shizuku",
    packageName: "moe.shizuku.privileged.api",
  },
};

const MOBILE_FEATURES: Array<{
  title: string;
  items: Array<{ name: string; desc: string }>;
}> = [
  {
    title: "5G 相关",
    items: [
      { name: "5G NR", desc: "开启 5G NSA/SA 可用性" },
      { name: "5GA/5G+ 图标", desc: "按国内阈值适配高级图标" },
      { name: "5G 信号强度调整", desc: "匹配中国大陆阈值显示" },
      { name: "VoNR", desc: "5G 语音开关与可见性" },
    ],
  },
  {
    title: "4G 相关",
    items: [
      { name: "VoLTE", desc: "4G 语音能力开关" },
      { name: "VoWiFi", desc: "Wi-Fi 通话能力开关" },
      { name: "LTE 显示为 4G", desc: "状态栏文案对齐国内习惯" },
      { name: "ViLTE（视频通话）", desc: "IMS 视频通话能力开关" },
    ],
  },
  {
    title: "其他",
    items: [
      { name: "跨 SIM 通话", desc: "副卡场景下跨卡 IMS 能力" },
      { name: "UT 补充服务", desc: "呼叫等待/呼叫转移等能力" },
      { name: "修复 TikTok 无网络", desc: "仅大陆 SIM 显示并可切换" },
      { name: "一键修复网络受限", desc: "自动修复联网验证地址" },
    ],
  },
];

function nowText(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function normalizeError(error: unknown): string {
  if (typeof error === "string" && error.trim().length > 0) return error;
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  return "未知错误";
}

function App() {
  const [adbEnv, setAdbEnv] = useState<AdbEnvironment | null>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [apkStatuses, setApkStatuses] = useState<BundledApkStatus[]>([]);
  const [selectedSerial, setSelectedSerial] = useState("");
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [message, setMessage] = useState<{ type: MessageType; text: string } | null>(null);

  const appendLog = useCallback((text: string) => {
    setLogs((prev) => [`[${nowText()}] ${text}`, ...prev].slice(0, 120));
  }, []);

  const selectedDevice = useMemo(
    () => devices.find((item) => item.serial === selectedSerial) ?? null,
    [devices, selectedSerial],
  );

  const connectedDeviceCount = useMemo(
    () => devices.filter((item) => item.state === "device").length,
    [devices],
  );

  const apkReadyMap = useMemo(() => {
    const map: Record<TargetKey, boolean> = { carrier: false, shizuku: false };
    apkStatuses.forEach((item) => {
      if (item.target === "carrier" || item.target === "shizuku") {
        map[item.target] = item.exists;
      }
    });
    return map;
  }, [apkStatuses]);

  const refreshState = useCallback(async () => {
    setBusyAction("sync");
    appendLog("开始同步状态");
    try {
      const [env, statusList] = await Promise.all([
        invoke<AdbEnvironment>("check_adb_environment"),
        invoke<BundledApkStatus[]>("get_bundled_apk_status"),
      ]);
      const deviceList = await invoke<DeviceInfo[]>("list_devices");
      setAdbEnv(env);
      setApkStatuses(statusList);
      setDevices(deviceList);
      setSelectedSerial((prev) =>
        prev && deviceList.some((item) => item.serial === prev)
          ? prev
          : (deviceList[0]?.serial ?? ""),
      );
      setMessage({ type: "success", text: "状态已同步" });
      appendLog(`同步完成：已发现 ${deviceList.length} 台设备`);
    } catch (error) {
      const text = normalizeError(error);
      setAdbEnv(null);
      setDevices([]);
      setSelectedSerial("");
      setMessage({ type: "error", text: `同步失败：${text}` });
      appendLog(`同步失败：${text}`);
      try {
        const statusList = await invoke<BundledApkStatus[]>("get_bundled_apk_status");
        setApkStatuses(statusList);
      } catch {
        setApkStatuses([]);
      }
    } finally {
      setBusyAction(null);
    }
  }, [appendLog]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const installTarget = useCallback(
    async (target: TargetKey) => {
      if (!selectedSerial) {
        setMessage({ type: "error", text: "请先连接并选择设备" });
        return;
      }
      if (!apkReadyMap[target]) {
        setMessage({ type: "error", text: `${TARGET_META[target].label} 安装包不存在` });
        return;
      }

      setBusyAction(`install-${target}`);
      appendLog(`开始安装 ${TARGET_META[target].label}`);

      try {
        const result = await invoke<InstallResult>("install_bundled_apk", {
          serial: selectedSerial,
          target,
        });

        if (result.success) {
          setMessage({ type: "success", text: `${TARGET_META[target].label} 安装成功` });
          appendLog(`${TARGET_META[target].label} 安装成功`);
        } else {
          const hint = result.hint?.trim();
          setMessage({
            type: "error",
            text: hint.length > 0 ? hint : `${TARGET_META[target].label} 安装失败`,
          });
          appendLog(`${TARGET_META[target].label} 安装失败：${result.output}`);
        }
      } catch (error) {
        const text = normalizeError(error);
        setMessage({ type: "error", text: `${TARGET_META[target].label} 安装失败：${text}` });
        appendLog(`${TARGET_META[target].label} 安装异常：${text}`);
      } finally {
        setBusyAction(null);
        void refreshState();
      }
    },
    [apkReadyMap, appendLog, refreshState, selectedSerial],
  );

  const repairInstallConflict = useCallback(async () => {
    if (!selectedSerial) {
      setMessage({ type: "error", text: "请先连接并选择设备" });
      return;
    }

    const confirmText =
      "将尝试清理设备上所有用户中的旧签名安装记录（Carrier IMS + Shizuku），用于修复安装冲突。是否继续？";
    if (!window.confirm(confirmText)) {
      return;
    }

    setBusyAction("repair");
    appendLog("开始执行安装冲突修复");
    try {
      const targets: TargetKey[] = ["carrier", "shizuku"];
      for (const target of targets) {
        const packageName = TARGET_META[target].packageName;
        const diagnosis = await invoke<PackageDiagnosis>("diagnose_package", {
          serial: selectedSerial,
          packageName,
        });

        if (diagnosis.installedOnUsers.length === 0) {
          appendLog(`${TARGET_META[target].label}：未检测到安装记录`);
          continue;
        }

        const cleanup = await invoke<CleanupResult>("cleanup_package_all_users", {
          serial: selectedSerial,
          packageName,
        });
        const successCount = cleanup.entries.filter((entry) => entry.success).length;
        appendLog(
          `${TARGET_META[target].label}：清理完成 ${successCount}/${cleanup.entries.length} 个用户`,
        );
      }
      setMessage({ type: "success", text: "安装冲突修复完成，可重新执行安装" });
    } catch (error) {
      const text = normalizeError(error);
      setMessage({ type: "error", text: `修复失败：${text}` });
      appendLog(`安装冲突修复失败：${text}`);
    } finally {
      setBusyAction(null);
      void refreshState();
    }
  }, [appendLog, refreshState, selectedSerial]);

  return (
    <div className="desktop-root">
      <main className="phone-layout">
        <header className="hero-card">
          <div className="hero-logo" aria-hidden="true">
            C
          </div>
          <div className="hero-text">
            <h1>Carrier IMS for Pixel</h1>
            <p>桌面助手（macOS） · 保持与手机版一致的用户体验</p>
          </div>
        </header>

        <section className="card">
          <div className="card-title-row">
            <h2>系统信息</h2>
            <button
              className="text-button"
              onClick={() => void refreshState()}
              disabled={busyAction === "sync"}
            >
              {busyAction === "sync" ? "同步中..." : "同步"}
            </button>
          </div>

          <div className="kv-list">
            <div className="kv-item">
              <span>当前版本</span>
              <strong>{APP_VERSION}</strong>
            </div>
            <div className="kv-item">
              <span>ADB 状态</span>
              <strong className={adbEnv?.available ? "state-ok" : "state-error"}>
                {adbEnv?.available ? "已就绪" : "未就绪"}
              </strong>
            </div>
            <div className="kv-item">
              <span>已连接设备</span>
              <strong>{connectedDeviceCount} 台</strong>
            </div>
            <div className="kv-item">
              <span>资源包检查</span>
              <strong>
                Carrier {apkReadyMap.carrier ? "OK" : "缺失"} / Shizuku{" "}
                {apkReadyMap.shizuku ? "OK" : "缺失"}
              </strong>
            </div>
          </div>

          {devices.length > 0 ? (
            <div className="device-selector">
              {devices.map((item) => {
                const active = item.serial === selectedSerial;
                return (
                  <button
                    key={item.serial}
                    className={`device-chip ${active ? "active" : ""}`}
                    onClick={() => setSelectedSerial(item.serial)}
                  >
                    <span className="chip-title">
                      {item.model || "Android 设备"} · {item.state}
                    </span>
                    <span className="chip-subtitle">{item.serial}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="hint-text">请通过 USB 连接手机并开启 USB 调试。</p>
          )}
        </section>

        <section className="card">
          <h2>快速操作</h2>
          <p className="hint-text">仅保留手机版用户可理解的关键操作，不展示底层命令细节。</p>
          <div className="action-grid">
            <button
              className="action-button primary"
              onClick={() => void installTarget("carrier")}
              disabled={busyAction !== null}
            >
              {busyAction === "install-carrier" ? "安装中..." : "安装 Carrier IMS"}
            </button>
            <button
              className="action-button"
              onClick={() => void installTarget("shizuku")}
              disabled={busyAction !== null}
            >
              {busyAction === "install-shizuku" ? "安装中..." : "安装 Shizuku"}
            </button>
            <button
              className="action-button warn"
              onClick={() => void repairInstallConflict()}
              disabled={busyAction !== null}
            >
              {busyAction === "repair" ? "修复中..." : "修复安装冲突"}
            </button>
          </div>
          {selectedDevice ? (
            <p className="hint-text">
              当前设备：{selectedDevice.model || "Android 设备"}（{selectedDevice.serial}）
            </p>
          ) : null}
        </section>

        <section className="card">
          <h2>功能列表（与手机版一致）</h2>
          <p className="hint-text">以下为手机版已支持功能；桌面版将逐步补齐同等入口。</p>
          <div className="feature-groups">
            {MOBILE_FEATURES.map((group) => (
              <article key={group.title} className="feature-group">
                <h3>{group.title}</h3>
                {group.items.map((item) => (
                  <div key={item.name} className="feature-row">
                    <div>
                      <p className="feature-name">{item.name}</p>
                      <p className="feature-desc">{item.desc}</p>
                    </div>
                    <span className="feature-tag">手机版可用</span>
                  </div>
                ))}
              </article>
            ))}
          </div>
        </section>

        <section className="card compact">
          <h2>支持作者</h2>
          <p className="hint-text">如果项目对你有帮助，欢迎在手机端应用内支持作者。</p>
          <a className="link-button" href="https://github.com/ryfineZ/carrier-ims-for-pixel" target="_blank">
            打开项目仓库
          </a>
        </section>

        {message ? (
          <div className={`message ${message.type}`}>
            <span>{message.text}</span>
          </div>
        ) : null}

        <section className="card compact">
          <div className="card-title-row">
            <h2>运行详情</h2>
            <button className="text-button" onClick={() => setShowDetails((prev) => !prev)}>
              {showDetails ? "收起" : "展开"}
            </button>
          </div>
          {showDetails ? (
            logs.length > 0 ? (
              <pre className="log-panel">{logs.join("\n")}</pre>
            ) : (
              <p className="hint-text">暂无日志。</p>
            )
          ) : (
            <p className="hint-text">默认收起，避免干扰常规操作。</p>
          )}
        </section>
      </main>
    </div>
  );
}

export default App;
