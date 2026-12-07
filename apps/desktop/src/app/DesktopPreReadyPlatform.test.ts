import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import { beforeEach, vi } from "vite-plus/test";

const {
  appendSwitchMock,
  getSwitchValueMock,
  hasSwitchMock,
  registerSchemesMock,
  setDesktopNameMock,
  mkdirSyncMock,
  writeFileSyncMock,
  copyFileSyncMock,
  execFileSyncMock,
  readFileSyncMock,
  statSyncMock,
  symlinkSyncMock,
} = vi.hoisted(() => ({
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn(),
  hasSwitchMock: vi.fn(),
  registerSchemesMock: vi.fn(),
  setDesktopNameMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  copyFileSyncMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  statSyncMock: vi.fn(),
  symlinkSyncMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    isPackaged: true,
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: appendSwitchMock,
      getSwitchValue: getSwitchValueMock,
      hasSwitch: hasSwitchMock,
    },
  },
  protocol: {
    registerSchemesAsPrivileged: registerSchemesMock,
  },
}));

vi.mock("node:fs", () => ({
  readFileSync: readFileSyncMock,
  statSync: statSyncMock,
  existsSync: () => false,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  copyFileSync: copyFileSyncMock,
  symlinkSync: symlinkSyncMock,
}));

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

describe("DesktopPreReadyPlatform", () => {
  beforeEach(() => {
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset();
    hasSwitchMock.mockReset();
    registerSchemesMock.mockReset();
    setDesktopNameMock.mockReset();
    mkdirSyncMock.mockReset();
    writeFileSyncMock.mockReset();
    copyFileSyncMock.mockReset();
    execFileSyncMock.mockReset();
    readFileSyncMock.mockReset().mockReturnValue("{}");
    statSyncMock.mockReset();
    symlinkSyncMock.mockReset();
  });

  it.effect.each(["valid", "missing", "invalid"])("handles %s local proxy settings", (config) => {
    vi.stubGlobal("__T3CODE_LOCAL_TELEMETRY_DISABLED__", true);
    vi.stubEnv("T3CODE_HOME", "/isolated");
    for (const key of [
      "HTTP_PROXY",
      "http_proxy",
      "HTTPS_PROXY",
      "https_proxy",
      "ALL_PROXY",
      "all_proxy",
      "NO_PROXY",
      "no_proxy",
      "NODE_USE_ENV_PROXY",
      "T3_PROXY_TEST_IGNORED",
    ]) {
      vi.stubEnv(key, undefined);
    }
    statSyncMock.mockImplementation((path: string) => {
      assert.equal(path, "/isolated/.env");
      if (config === "missing") throw Object.assign(new Error("not found"), { code: "ENOENT" });
      return { isFile: () => true, size: 300 };
    });
    readFileSyncMock.mockImplementation((path: string) => {
      assert.equal(path, "/isolated/.env");
      if (config === "invalid") return "http_proxy=not-a-url\nhttps_proxy=file:///tmp/socket";
      return [
        'export http_proxy="http://127.0.0.1:6153"',
        "https_proxy=http://127.0.0.1:6153",
        "all_proxy=socks5://127.0.0.1:6153",
        "no_proxy=192.0.2.10,127.0.0.1,localhost",
        "T3_PROXY_TEST_IGNORED=ignored",
      ].join("\n");
    });
    return Effect.gen(function* () {
      yield* DesktopPreReadyPlatform.make;
      const env = yield* HostProcess.Environment;
      if (config === "valid") {
        assert.equal(env.HTTP_PROXY, "http://127.0.0.1:6153");
        assert.equal(env.ALL_PROXY, "socks5://127.0.0.1:6153");
        assert.equal(env.NODE_USE_ENV_PROXY, "1");
        assert.isUndefined(env.T3_PROXY_TEST_IGNORED);
        assert.includeDeepMembers(appendSwitchMock.mock.calls, [
          [
            "proxy-server",
            "http=http://127.0.0.1:6153;https=http://127.0.0.1:6153;socks=socks5://127.0.0.1:6153",
          ],
          ["proxy-bypass-list", "192.0.2.10;127.0.0.1;localhost;::1;[::1]"],
        ]);
        assert.equal(env.CLERK_TELEMETRY_DISABLED, "1");
        assert.equal(env.DO_NOT_TRACK, "1");
      } else {
        assert.isUndefined(env.NODE_USE_ENV_PROXY);
        assert.deepEqual(appendSwitchMock.mock.calls, []);
      }
    }).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.ensuring(
        Effect.sync(() => {
          vi.unstubAllEnvs();
          vi.unstubAllGlobals();
        }),
      ),
    );
  });

  it.effect(
    "loads local proxy without telemetry flag, preserves existing env, maps http all_proxy, and warns on invalid entries",
    () => {
      vi.stubGlobal("__T3CODE_LOCAL_TELEMETRY_DISABLED__", false);
      vi.stubEnv("T3CODE_HOME", "/isolated");
      for (const key of [
        "http_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "no_proxy",
        "NODE_USE_ENV_PROXY",
        "CLERK_TELEMETRY_DISABLED",
        "DO_NOT_TRACK",
      ]) {
        vi.stubEnv(key, undefined);
      }
      vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:9000");
      vi.stubEnv("NO_PROXY", "internal.local");
      const warnings: string[] = [];
      statSyncMock.mockReturnValue({ isFile: () => true, size: 200 });
      readFileSyncMock.mockReturnValue(
        [
          "http_proxy=http://127.0.0.1:6153",
          "https_proxy=http://user:pass@127.0.0.1:6153",
          "all_proxy=http://127.0.0.1:7890",
        ].join("\n"),
      );
      return Effect.gen(function* () {
        yield* DesktopPreReadyPlatform.make;
        const env = yield* HostProcess.Environment;
        assert.equal(env.HTTP_PROXY, "http://127.0.0.1:9000");
        assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:7890");
        assert.equal(env.ALL_PROXY, "http://127.0.0.1:7890");
        assert.equal(env.NO_PROXY, "internal.local,127.0.0.1,localhost,::1,[::1]");
        assert.equal(env.NODE_USE_ENV_PROXY, "1");
        assert.isUndefined(env.CLERK_TELEMETRY_DISABLED);
        assert.includeDeepMembers(appendSwitchMock.mock.calls, [
          ["proxy-server", "https=http://127.0.0.1:7890"],
          ["proxy-bypass-list", "internal.local;127.0.0.1;localhost;::1;[::1]"],
        ]);
        assert.deepEqual(warnings, ["Ignoring invalid https_proxy entry in /isolated/.env"]);
      }).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ logLevel, message }) => {
              if (logLevel === "Warn") warnings.push(String(message));
            }),
          ]),
        ),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.ensuring(
          Effect.sync(() => {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
          }),
        ),
      );
    },
  );

  it.effect.each([
    { previousEntry: undefined, label: "missing" },
    { previousEntry: 'Exec="/Applications/deleted-previous.AppImage" %U', label: "stale" },
  ])("prepares a $label Linux desktop entry before startup yields", ({ previousEntry }) => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    let desktopName = "t3code.desktop";
    let desktopEntry = previousEntry;
    let iconInstalled = false;
    let handler: string | undefined;
    const iconSource = "/tmp/.mount_T3/resources/app.asar/apps/desktop/prod-resources/icon.png";
    const iconPath = "/xdg/icons/com.t3tools.T3Code.desktop.png";
    const iconBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    readFileSyncMock.mockImplementation((path: string) => {
      if (path === iconSource) return iconBytes;
      return "{}";
    });
    setDesktopNameMock.mockImplementation((name: string) => {
      desktopName = name;
    });
    writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
      if (path === "/xdg/applications/com.t3tools.T3Code.desktop") desktopEntry = String(contents);
      if (path === "/xdg/com.t3tools.T3Code/open-url") handler = String(contents);
      if (path === iconPath) iconInstalled = Buffer.compare(Buffer.from(contents), iconBytes) === 0;
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const portalIdentity = Promise.resolve().then(() => ({
          desktopName,
          desktopEntry,
          iconInstalled,
          handler,
        }));
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(
              DesktopConfig.layerTest({
                XDG_DATA_HOME: "/xdg",
                APPIMAGE: "/Applications/current.AppImage",
              }),
            ),
          ),
        );
        const identity = yield* Effect.promise(() => portalIdentity);
        assert.equal(identity.desktopName, "com.t3tools.T3Code.desktop");
        assert.include(identity.desktopEntry ?? "", "Exec=/xdg/com.t3tools.T3Code/open-url %U");
        assert.include(identity.handler ?? "", "app='/Applications/current.AppImage'");
        assert.include(identity.desktopEntry ?? "", "Name=T3 Code (Beta)");
        assert.include(identity.desktopEntry ?? "", "MimeType=x-scheme-handler/t3code;");
        assert.include(
          identity.desktopEntry ?? "",
          "Icon=/xdg/icons/com.t3tools.T3Code.desktop.png",
        );
        assert.equal(
          copyFileSyncMock.mock.calls.length,
          0,
          "icon must not be copied out of the app bundle",
        );
        assert.isTrue(identity.iconInstalled, "icon must be written from the bundled bytes");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect.each([{ relaunchedByUpdater: "true", restored: true }])(
    "restores the versioned AppImage path an update removed (updater relaunch: $relaunchedByUpdater)",
    ({ relaunchedByUpdater, restored }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const entryPath = "/xdg/applications/com.t3tools.T3Code.desktop";
      const files = new Map([[entryPath, "Exec=/Applications/T3-Code-0.1.8-x86_64.AppImage %U\n"]]);
      readFileSyncMock.mockImplementation((path: string) => files.get(path) ?? "{}");
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        files.set(path, String(contents));
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              Layer.provide(
                DesktopConfig.layerTest({
                  XDG_DATA_HOME: "/xdg",
                  APPIMAGE: "/Applications/T3-Code-x86_64.AppImage",
                  APPIMAGE_SILENT_INSTALL: relaunchedByUpdater,
                }),
              ),
            ),
          );
          assert.deepEqual(
            symlinkSyncMock.mock.calls,
            restored
              ? [["T3-Code-x86_64.AppImage", "/Applications/T3-Code-0.1.8-x86_64.AppImage"]]
              : [],
          );
          assert.include(
            files.get("/xdg/com.t3tools.T3Code/open-url"),
            "app='/Applications/T3-Code-x86_64.AppImage'",
          );
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );
});
