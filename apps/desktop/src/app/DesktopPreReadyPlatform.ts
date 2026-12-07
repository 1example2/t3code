// @effect-diagnostics nodeBuiltinImport:off - pre-ready Electron setup reads settings, prepares the Linux desktop entry, and asks Hyprland for its version synchronously before app services are available.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { localTelemetryDisabled } from "@t3tools/shared/telemetryId";

import * as DesktopEarlyElectronStartup from "./DesktopEarlyElectronStartup.ts";
import { trimmedString } from "./DesktopConfig.ts";
import { resolveDesktopAppBranding } from "./DesktopEnvironment.ts";
import {
  appImageUrlHandlerPath,
  renderAppImageUrlHandler,
  renderUrlHandlerDesktopEntry,
  replacedVersionedAppImagePath,
} from "./DesktopLinuxUrlHandler.ts";
import { resolveDesktopBaseDir } from "./DesktopStatePaths.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";

export interface DesktopPreReadyCommandLineReader {
  readonly hasSwitch: (switchName: string) => boolean;
  readonly getSwitchValue: (switchName: string) => string;
}

function readCommandLineSwitchValue(
  commandLine: DesktopPreReadyCommandLineReader,
  switchName: string,
): string | null {
  if (!commandLine.hasSwitch(switchName)) {
    return null;
  }

  const value = commandLine.getSwitchValue(switchName).trim();
  return value.length > 0 ? value : null;
}

function hasNonEmptyEnv(key: string): boolean {
  return Boolean(process.env[key]?.trim() || process.env[key.toUpperCase()]?.trim());
}

function installLocalTelemetryEnv(): void {
  process.env.CLERK_TELEMETRY_DISABLED = "1";
  process.env.DO_NOT_TRACK = "1";
}

function installLocalProxy(homeDirectory: string): ReadonlyArray<string> {
  const warnings: string[] = [];
  const baseDir = resolveDesktopBaseDir({
    homeDirectory,
    joinPath: NodePath.join,
    t3Home: Option.fromUndefinedOr(process.env.T3CODE_HOME),
  });
  const path = NodePath.join(baseDir, ".env");
  let entries: NodeJS.ProcessEnv;
  try {
    const file = NodeFS.statSync(path);
    if (!file?.isFile() || file.size > 64 * 1024) return warnings;
    entries = NodeUtil.parseEnv(NodeFS.readFileSync(path, "utf8"));
  } catch {
    return warnings;
  }

  const rules = new Map<string, string>();
  for (const key of ["http_proxy", "https_proxy", "all_proxy"] as const) {
    if (hasNonEmptyEnv(key)) continue;
    const value = (entries[key] ?? entries[key.toUpperCase()])?.trim();
    if (!value) continue;
    const proxy = URL.parse(value);
    if (
      !proxy ||
      !["http:", "https:", ...(key === "all_proxy" ? ["socks4:", "socks5:"] : [])].includes(
        proxy.protocol,
      ) ||
      !/^[a-z0-9.:[\]_-]+$/i.test(proxy.hostname) ||
      proxy.username ||
      proxy.password ||
      proxy.search ||
      proxy.hash ||
      (proxy.pathname !== "" && proxy.pathname !== "/")
    ) {
      warnings.push(`Ignoring invalid ${key} entry in ${path}`);
      continue;
    }
    const address = `${proxy.protocol}//${proxy.host}`;
    process.env[key] = address;
    process.env[key.toUpperCase()] = address;
    if (key === "http_proxy") {
      rules.set("http", address);
    } else if (key === "https_proxy") {
      rules.set("https", address);
    } else if (proxy.protocol === "socks4:" || proxy.protocol === "socks5:") {
      rules.set("socks", address);
    } else {
      for (const [fallbackKey, scheme] of [
        ["http_proxy", "http"],
        ["https_proxy", "https"],
      ] as const) {
        if (!hasNonEmptyEnv(fallbackKey)) {
          process.env[fallbackKey] = address;
          process.env[fallbackKey.toUpperCase()] = address;
          rules.set(scheme, address);
        }
      }
    }
  }
  if (rules.size === 0) return warnings;

  const parseNoProxy = (raw: string | undefined) =>
    (raw ?? "")
      .split(",")
      .map((host) => host.trim())
      .filter((host) => /^[a-z0-9.*:[\]/_-]+$/i.test(host));
  const bypass = new Set([
    ...parseNoProxy(process.env.no_proxy ?? process.env.NO_PROXY),
    ...parseNoProxy(entries.no_proxy ?? entries.NO_PROXY),
    "127.0.0.1",
    "localhost",
    "::1",
    "[::1]",
  ]);
  process.env.no_proxy = process.env.NO_PROXY = [...bypass].join(",");
  process.env.NODE_USE_ENV_PROXY = "1";
  const commandLine = Electron.app.commandLine;
  if (!commandLine.hasSwitch("proxy-server"))
    commandLine.appendSwitch(
      "proxy-server",
      [...rules].map(([scheme, address]) => `${scheme}=${address}`).join(";"),
    );
  if (!commandLine.hasSwitch("proxy-bypass-list"))
    commandLine.appendSwitch("proxy-bypass-list", [...bypass].join(";"));
  return warnings;
}

export const resolveEarlyLinuxElectronOptionsFromProcess = (
  homeDirectory: string,
): DesktopEarlyElectronStartup.EarlyLinuxElectronOptions =>
  DesktopEarlyElectronStartup.resolveEarlyLinuxElectronOptions({
    env: process.env,
    homeDirectory,
    joinPath: NodePath.posix.join,
    readFileString: (path) => NodeFS.readFileSync(path, "utf8"),
  });

export class DesktopPreReadyElectronOptions extends Context.Service<
  DesktopPreReadyElectronOptions,
  {
    readonly linux: DesktopEarlyElectronStartup.EarlyLinuxElectronOptions | null;
    readonly linuxPasswordStoreCommandLine: string | null;
  }
>()("@t3tools/desktop/app/DesktopPreReadyPlatform/DesktopPreReadyElectronOptions") {}

const LinuxDesktopEntryConfig = Config.all({
  xdgDataHome: trimmedString("XDG_DATA_HOME"),
  launcherPath: trimmedString("T3CODE_DESKTOP_LAUNCHER_PATH"),
  appImagePath: trimmedString("APPIMAGE"),
  // electron-updater sets this on the AppImage it relaunches after installing an update.
  relaunchedByUpdater: trimmedString("APPIMAGE_SILENT_INSTALL"),
});

/** @public */
export const make = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const homeDirectory = yield* HostProcess.HomeDirectory;
  const linuxDesktopEntryConfig = yield* LinuxDesktopEntryConfig;
  const { options, proxyWarnings } = yield* Effect.sync(() => {
    if (localTelemetryDisabled()) {
      installLocalTelemetryEnv();
    }
    const proxyWarnings =
      platform === "darwin" && Electron.app.isPackaged ? installLocalProxy(homeDirectory) : [];
    const linuxPasswordStoreCommandLine =
      platform === "linux"
        ? readCommandLineSwitchValue(Electron.app.commandLine, "password-store")
        : null;
    const linux =
      platform === "linux" ? resolveEarlyLinuxElectronOptionsFromProcess(homeDirectory) : null;

    if (linux !== null) {
      DesktopEarlyElectronStartup.restoreEarlyLinuxDeviceScaleFactor({
        env: process.env,
        homeDirectory,
        joinPath: NodePath.posix.join,
        commandLine: Electron.app.commandLine,
        readFileString: (path) => NodeFS.readFileSync(path, "utf8"),
        writeFileString: (path, value) => {
          NodeFS.mkdirSync(NodePath.posix.dirname(path), { recursive: true });
          NodeFS.writeFileSync(path, value, "utf8");
        },
      });
      // The portal also requires a valid desktop entry. An AppImage update may
      // have removed the executable referenced by the previous launch's entry.
      try {
        const applicationsDir = NodePath.posix.join(
          Option.getOrElse(linuxDesktopEntryConfig.xdgDataHome, () =>
            NodePath.posix.join(homeDirectory, ".local", "share"),
          ),
          "applications",
        );
        NodeFS.mkdirSync(applicationsDir, { recursive: true });
        const iconPath = Electron.app.isPackaged
          ? NodePath.posix.join(
              applicationsDir,
              "..",
              "icons",
              `${linux.linuxDesktopEntryName}.png`,
            )
          : undefined;
        if (iconPath !== undefined) {
          try {
            NodeFS.mkdirSync(NodePath.posix.dirname(iconPath), { recursive: true });
            // Electron's copyFileSync from app.asar extracts to a temp file it never deletes.
            NodeFS.writeFileSync(
              iconPath,
              NodeFS.readFileSync(
                NodePath.posix.join(
                  Electron.app.getAppPath(),
                  "apps/desktop/prod-resources/icon.png",
                ),
              ),
            );
          } catch {}
        }
        const desktopEntryPath = NodePath.posix.join(applicationsDir, linux.linuxDesktopEntryName);
        const { appImagePath } = linuxDesktopEntryConfig;
        if (
          Option.isSome(appImagePath) &&
          Option.isNone(linuxDesktopEntryConfig.launcherPath) &&
          Option.contains(linuxDesktopEntryConfig.relaunchedByUpdater, "true")
        ) {
          try {
            const replacedPath = replacedVersionedAppImagePath({
              previousEntry: NodeFS.readFileSync(desktopEntryPath, "utf8"),
              appImagePath: appImagePath.value,
            });
            // Relative, so the pair survives a moved folder; symlink never overwrites a file.
            if (replacedPath !== null) {
              NodeFS.symlinkSync(NodePath.posix.basename(appImagePath.value), replacedPath);
            }
          } catch {}
        }
        let execTarget =
          Option.getOrUndefined(linuxDesktopEntryConfig.launcherPath) ?? process.execPath;
        if (Option.isNone(linuxDesktopEntryConfig.launcherPath) && Option.isSome(appImagePath)) {
          const handlerPath = appImageUrlHandlerPath(
            applicationsDir,
            linux.linuxDesktopEntryName,
            NodePath.posix.join,
          );
          // Only the instance holding the single-instance lock records itself, after startup.
          if (!NodeFS.existsSync(handlerPath)) {
            NodeFS.mkdirSync(NodePath.posix.dirname(handlerPath), { recursive: true });
            NodeFS.writeFileSync(
              handlerPath,
              renderAppImageUrlHandler({
                appImagePath: appImagePath.value,
                executablePath: process.execPath,
                pid: process.pid,
              }),
              { encoding: "utf8", mode: 0o755 },
            );
          }
          execTarget = handlerPath;
        }
        NodeFS.writeFileSync(
          desktopEntryPath,
          renderUrlHandlerDesktopEntry({
            displayName: resolveDesktopAppBranding({
              isDevelopment: linux.isDevelopment,
              appVersion: Electron.app.getVersion(),
            }).displayName,
            execTarget,
            scheme: ElectronProtocol.getDesktopScheme(linux.isDevelopment),
            ...(iconPath === undefined ? {} : { iconPath }),
          }),
          "utf8",
        );
      } catch {}
      // Chromium caches portal identity; set it before any asynchronous initialization.
      Electron.app.setDesktopName(linux.linuxDesktopEntryName);
      if (linux.passwordStore !== null && linuxPasswordStoreCommandLine === null) {
        Electron.app.commandLine.appendSwitch("password-store", linux.passwordStore);
      }
      // Chromium keeps only the last --disable-features value, so pass the merged list.
      const disableFeatures = DesktopEarlyElectronStartup.resolveLinuxDisableFeaturesSwitch({
        env: process.env,
        ozonePlatform: readCommandLineSwitchValue(Electron.app.commandLine, "ozone-platform"),
        enableFeatures: readCommandLineSwitchValue(Electron.app.commandLine, "enable-features"),
        disableFeatures: readCommandLineSwitchValue(Electron.app.commandLine, "disable-features"),
        readHyprctlVersionJson: () =>
          NodeChildProcess.execFileSync("hyprctl", ["version", "-j"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            timeout: 1000,
            maxBuffer: 64 * 1024,
          }),
      });
      if (disableFeatures !== null) {
        Electron.app.commandLine.appendSwitch("disable-features", disableFeatures);
      }
    }

    return {
      options: {
        linux,
        linuxPasswordStoreCommandLine,
      } satisfies DesktopPreReadyElectronOptions["Service"],
      proxyWarnings,
    };
  });
  for (const warning of proxyWarnings) {
    yield* Effect.logWarning(warning);
  }
  return options;
}).pipe(Effect.withSpan("desktop.electron.configureBeforeReady"));

// Complete scheme privileges and switches before later layers can observe app readiness.
export const layer = Layer.mergeAll(
  ElectronProtocol.layerSchemePrivileges,
  Layer.effect(DesktopPreReadyElectronOptions, make),
);
