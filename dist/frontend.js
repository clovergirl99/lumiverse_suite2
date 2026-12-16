// src/shared/bus.ts
function noop() {}
function createSuiteBus() {
  const listeners = new Map;
  let disposed = false;
  const remove = (key, listener) => {
    const bucket = listeners.get(key);
    if (!bucket)
      return;
    bucket.delete(listener);
    if (bucket.size === 0)
      listeners.delete(key);
  };
  const on = (key, listener) => {
    if (disposed)
      return noop;
    let bucket = listeners.get(key);
    if (!bucket) {
      bucket = new Set;
      listeners.set(key, bucket);
    }
    const typedListener = listener;
    bucket.add(typedListener);
    let active = true;
    return () => {
      if (!active)
        return;
      active = false;
      remove(key, listener);
    };
  };
  const bus = {
    on,
    subscribe: on,
    once(key, listener) {
      let unsubscribe = noop;
      unsubscribe = on(key, (value) => {
        unsubscribe();
        listener(value);
      });
      return unsubscribe;
    },
    emit(key, value) {
      if (disposed)
        return;
      const bucket = listeners.get(key);
      if (!bucket)
        return;
      let firstError;
      for (const listener of [...bucket]) {
        try {
          listener(value);
        } catch (error) {
          firstError ??= error;
        }
      }
      if (firstError !== undefined)
        throw firstError;
    },
    clear(key) {
      if (key === undefined)
        listeners.clear();
      else
        listeners.delete(key);
    },
    dispose() {
      if (disposed)
        return;
      disposed = true;
      listeners.clear();
    },
    get disposed() {
      return disposed;
    }
  };
  return bus;
}

// src/shared/styles.ts
function noOp() {}
function createModuleStyleLifecycle(dom) {
  const disposers = new Set;
  let disposed = false;
  const clear = () => {
    for (const dispose of [...disposers].reverse())
      dispose();
  };
  return {
    add(css, options) {
      if (disposed)
        return noOp;
      const hostDispose = dom?.addStyle(css, options);
      let active = true;
      const dispose = () => {
        if (!active)
          return;
        active = false;
        disposers.delete(dispose);
        hostDispose?.();
      };
      disposers.add(dispose);
      return dispose;
    },
    clear,
    dispose() {
      if (disposed)
        return;
      clear();
      disposed = true;
    },
    get disposed() {
      return disposed;
    },
    get size() {
      return disposers.size;
    }
  };
}
function createStyleRegistry(dom) {
  const scopes = new Map;
  const forModule = (moduleId) => {
    let scope = scopes.get(moduleId);
    if (!scope || scope.disposed) {
      scope = createModuleStyleLifecycle(dom);
      scopes.set(moduleId, scope);
    }
    return scope;
  };
  return {
    forModule,
    disposeModule(moduleId) {
      forModule(moduleId).dispose();
    },
    disposeAll() {
      for (const scope of scopes.values())
        scope.dispose();
    }
  };
}

// src/suite.ts
var MODULE_IDS = [
  "chat_controls",
  "quick_toolbar",
  "lore_indicator",
  "connections_picker",
  "portrait_dock",
  "character_display",
  "character_library_scope",
  "lorebook_token_counts",
  "lorebook_workspace",
  "homepage_library"
];
var PRODUCTIVITY_TAB = {
  id: "productivity",
  title: "UI Productivity"
};
function toSuiteSettings(settings) {
  return settings;
}
function createProductivitySettingsLifecycle(ctx, generation) {
  const register = ctx.ui?.registerSettingsTab;
  const mount = ctx.components?.mountHostSurface;
  if (typeof register !== "function" || typeof mount !== "function")
    return () => {
      return;
    };
  let destroyed = false;
  const registration = register(PRODUCTIVITY_TAB);
  const props = {
    contractVersion: 1,
    ownerToken: "lumiverse_suite_productivity",
    generation,
    capabilities: []
  };
  const renderer = mount(registration.root, "productivity.settings.workspace", props);
  return () => {
    if (destroyed)
      return;
    destroyed = true;
    renderer.destroy();
    registration.destroy();
  };
}
function createSuite(ctx, registrations = []) {
  const styles = createStyleRegistry(ctx.dom);
  const started = [];
  const diagnostics = [];
  let running = false;
  let bus = createSuiteBus();
  let productivitySettingsGeneration = 0;
  let destroyProductivitySettings;
  const stopStarted = async () => {
    let firstError;
    while (started.length > 0) {
      const current = started.pop();
      if (!current)
        continue;
      try {
        await current.module.stop();
      } catch (error) {
        firstError ??= error;
      } finally {
        current.styles.dispose();
      }
    }
    return firstError;
  };
  return {
    async start() {
      if (running)
        return;
      diagnostics.length = 0;
      running = true;
      if (bus.disposed)
        bus = createSuiteBus();
      destroyProductivitySettings = createProductivitySettingsLifecycle(ctx, ++productivitySettingsGeneration);
      const startupRegistrations = [
        ...registrations.filter((registration) => registration.module.id === "homepage_library"),
        ...registrations.filter((registration) => registration.module.id !== "homepage_library")
      ];
      for (const registration of startupRegistrations) {
        if (!registration.enabled)
          continue;
        const moduleStyles = styles.forModule(registration.module.id);
        try {
          await registration.module.start({
            moduleId: registration.module.id,
            settings: toSuiteSettings(ctx.settings),
            styles: moduleStyles,
            host: ctx,
            bus
          });
          started.push({ module: registration.module, styles: moduleStyles });
        } catch (error) {
          diagnostics.push({ moduleId: registration.module.id, error });
          console.error("[Lumiverse Suite] Module start failed:", registration.module.id, error);
          try {
            await registration.module.stop();
          } catch {}
          moduleStyles.dispose();
        }
      }
      running = started.length > 0;
      if (!running) {
        destroyProductivitySettings?.();
        destroyProductivitySettings = undefined;
        styles.disposeAll();
        bus.dispose();
      }
    },
    async stop() {
      if (!running && started.length === 0)
        return;
      running = false;
      const firstError = await stopStarted();
      try {
        destroyProductivitySettings?.();
        destroyProductivitySettings = undefined;
      } finally {
        styles.disposeAll();
        bus.dispose();
      }
      if (firstError !== undefined)
        throw firstError;
    },
    getDiagnostics() {
      return diagnostics.slice();
    }
  };
}

// src/shared/drawer-navigation.ts
var CLOSED_NAVIGATION_CSS = `
/* Keep the existing tab and Settings buttons in view while the panel is closed. */
[data-app-root]:not([data-duo-layout]) > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer]) {
  transform: none !important;
}

[data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] {
  display: flex !important;
  width: max-content !important;
  pointer-events: none;
  overflow: visible;
}

[data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] > :not([data-spindle-mount="sidebar"]),
[data-app-root]:not([data-duo-layout]) > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer]) > button {
  display: none !important;
}

[data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] > [data-spindle-mount="sidebar"] {
  display: flex !important;
  position: relative !important;
  inset: auto !important;
  transform: none !important;
  visibility: visible !important;
  pointer-events: auto;
}

@media (max-width: 600px) {
  [data-app-root]:not([data-duo-layout]) > :has(> [data-lumiverse-surface="viewport-drawer"]):not([data-duo-drawer]) {
    position: relative !important;
    inset: auto !important;
    order: -1;
    flex: none;
  }

  [data-app-root]:not([data-duo-layout]) > :not([data-duo-drawer]) > [data-lumiverse-surface="viewport-drawer"] {
    width: 100% !important;
    height: auto;
  }
}`;
function installDrawerNavigation(ctx) {
  const events = ctx.ui?.events;
  if (!events?.getDrawerState || !events.onDrawerChange)
    return () => {
      return;
    };
  let removeStyle;
  const update = ({ open }) => {
    if (open) {
      removeStyle?.();
      removeStyle = undefined;
    } else {
      removeStyle ??= ctx.dom.addStyle(CLOSED_NAVIGATION_CSS);
    }
  };
  const unsubscribe = events.onDrawerChange(update);
  try {
    update(events.getDrawerState());
  } catch (error) {
    unsubscribe();
    throw error;
  }
  return () => {
    try {
      unsubscribe();
    } finally {
      removeStyle?.();
      removeStyle = undefined;
    }
  };
}

// src/shared/theme.ts
var themeBridgeCss = `:root {
  --lumiverse-suite-surface: var(--lumiverse-bg, #1c1826);
  --lumiverse-suite-surface-elevated: var(--lumiverse-bg-elevated, #231e30);
  --lumiverse-suite-surface-hover: var(--lumiverse-bg-hover, #2d283a);
  --lumiverse-suite-text: var(--lumiverse-text, rgba(255, 255, 255, 0.9));
  --lumiverse-suite-text-muted: var(--lumiverse-text-muted, rgba(255, 255, 255, 0.65));
  --lumiverse-suite-accent: var(--lumiverse-primary, #9370db);
  --lumiverse-suite-accent-hover: var(--lumiverse-primary-hover, #a784ef);
  --lumiverse-suite-border: var(--lumiverse-border, rgba(147, 112, 219, 0.12));
  --lumiverse-suite-radius: var(--lumiverse-radius, 8px);
  --lumiverse-suite-shadow: var(--lumiverse-shadow, 0 4px 6px -1px rgba(0, 0, 0, 0.3));
  --lumiverse-suite-transition: var(--lumiverse-transition, 200ms ease);
  --lumiverse-suite-font-family: var(--lumiverse-font-family, sans-serif);
}`;
var bridges = new WeakMap;
var globalBridgeKey = {};
function installThemeBridge(addStyle, owner = globalBridgeKey) {
  let bridge = bridges.get(owner);
  if (!bridge) {
    bridge = { dispose: addStyle(themeBridgeCss), references: 0 };
    bridges.set(owner, bridge);
  }
  bridge.references += 1;
  let disposed = false;
  return () => {
    if (disposed)
      return;
    disposed = true;
    bridge.references -= 1;
    if (bridge.references > 0)
      return;
    bridge.dispose();
    bridges.delete(owner);
  };
}

// src/shared/public-sdk.ts
function asMount(id) {
  return id;
}
function isScopedHostRoot(value) {
  if (!value || typeof value !== "object")
    return false;
  const node = value;
  return node.nodeType === 1 && typeof node.querySelectorAll === "function" && typeof node.append === "function";
}
function requireScopedHostRoot(value, code) {
  if (!isScopedHostRoot(value))
    throw new Error(code);
  return value;
}
function ownerDocumentOf(root) {
  return root.ownerDocument ?? undefined;
}
function readExtensionInstallationId(ctx) {
  const nested = ctx.host?.extensionInstallationId;
  if (typeof nested === "string" && nested.length > 0)
    return nested;
  const direct = ctx.extensionInstallationId;
  return typeof direct === "string" && direct.length > 0 ? direct : undefined;
}
function bookIdFromScopedRow(row) {
  let current = row;
  while (current) {
    if (current instanceof HTMLElement) {
      const bookId = current.dataset.worldBookEntriesBookId;
      if (bookId)
        return bookId;
    }
    current = current.parentElement;
  }
  return;
}

// src/shared/productivity-host-surface.ts
function sameValue(left, right) {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}
function traceSettings(stage, data) {}
function portraitDockSummary(value) {
  const source = record(value);
  if (!source)
    return;
  const rect = record(source.rect);
  return {
    open: source.open,
    dockSide: source.dockSide,
    defaultDockSide: source.defaultDockSide,
    rememberSizePosition: source.rememberSizePosition,
    pinned: source.pinned,
    rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : undefined
  };
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
}
function ownerToken(context) {
  const candidate = readExtensionInstallationId(context.host);
  return candidate && /^[A-Za-z0-9_-]{1,128}$/.test(candidate) ? candidate : "lumiverse_suite";
}
function settingsRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
}
function createProductivityHostSurfaceModule(options) {
  let running = false;
  let context;
  let settings;
  let watchStop;
  let handle;
  let eventStop;
  let mountedPoint;
  const inFlightMounts = new Set;
  let generation = 0;
  let launcherHandle;
  let launcherEventStop;
  let launcherPoint;
  let launcherGeneration = 0;
  let panelOpen = false;
  let handledCommands = new Set;
  let quickToolbarActionHandle;
  let quickToolbarActionStop;
  const clearSurface = () => {
    generation += 1;
    eventStop?.();
    eventStop = undefined;
    try {
      handle?.destroy?.();
    } catch {}
    handle = undefined;
    mountedPoint = undefined;
  };
  const clearLauncher = () => {
    launcherGeneration += 1;
    launcherEventStop?.();
    launcherEventStop = undefined;
    try {
      launcherHandle?.destroy?.();
    } catch {}
    launcherHandle = undefined;
    launcherPoint = undefined;
  };
  const clearQuickToolbarAction = () => {
    quickToolbarActionStop?.();
    quickToolbarActionStop = undefined;
    try {
      quickToolbarActionHandle?.destroy?.();
    } catch {}
    quickToolbarActionHandle = undefined;
  };
  const props = (surfaceId) => ({
    contractVersion: 1,
    ownerToken: context ? ownerToken(context) : "lumiverse_suite",
    generation,
    capabilities: surfaceId === "connections_picker.panel" || surfaceId === "activated_lore.panel" ? ["close"] : options.panel && surfaceId === options.surfaceId ? ["open"] : [],
    state: surfaceId === "connections_picker.panel" ? { ...settingsRecord(settings), open: panelOpen } : settingsRecord(settings)
  });
  const launcherProps = () => ({
    contractVersion: 1,
    ownerToken: context ? ownerToken(context) : "lumiverse_suite",
    generation: launcherGeneration,
    capabilities: ["open"],
    state: settingsRecord(settings)
  });
  const hostApi = () => {
    const host = context?.host;
    if (!host?.ui?.mount || !host.components?.mountHostSurface)
      return;
    return host;
  };
  const ownsCommand = (payload, surfaceId, command, expectedGeneration) => {
    const value = payload;
    if (value.command !== command || value.generation !== expectedGeneration || value.ownerToken !== (context ? ownerToken(context) : "lumiverse_suite") || typeof value.invocationId !== "string")
      return false;
    const invocationId = value.invocationId;
    if (!new RegExp(`^${surfaceId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${expectedGeneration}:\\d+$`).test(invocationId))
      return false;
    if (handledCommands.has(invocationId))
      return false;
    handledCommands.add(invocationId);
    return true;
  };
  const mountLauncher = (host) => {
    if (!options.launcher || !settings)
      return;
    const point = options.launcher.mountPoint(settings);
    if (launcherHandle && launcherPoint === point) {
      try {
        launcherHandle.update?.(launcherProps());
      } catch (error) {
        clearLauncher();
        throw error;
      }
      return;
    }
    clearLauncher();
    try {
      const root = host.ui.mount(asMount(point));
      launcherGeneration += 1;
      launcherHandle = host.components.mountHostSurface(root, options.launcher.surfaceId, launcherProps());
      launcherPoint = point;
      launcherEventStop = launcherHandle.on?.("command", (payload) => {
        if (!ownsCommand(payload, options.launcher.surfaceId, "open", launcherGeneration))
          return;
        panelOpen = true;
        reconcile();
      });
    } catch (error) {
      clearLauncher();
      throw error;
    }
  };
  const mountQuickToolbarAction = (host) => {
    const descriptor = options.quickToolbarAction;
    const register = host.ui?.registerInputBarAction;
    if (!descriptor || !register || quickToolbarActionHandle)
      return;
    quickToolbarActionHandle = register({
      id: descriptor.id,
      label: descriptor.label,
      subtitle: descriptor.subtitle,
      iconName: descriptor.iconName,
      placement: "quick_toolbar",
      enabled: true
    });
    quickToolbarActionStop = quickToolbarActionHandle.onClick?.(() => {
      if (!running || !settings || !options.enabled(settings))
        return;
      panelOpen = true;
      reconcile();
    });
  };
  let coreSettings;
  const mountSurface = (host) => {
    if (!settings || options.surfaceId === "connections_picker.panel" && !panelOpen) {
      clearSurface();
      return;
    }
    if (options.shouldMountSurface && !options.shouldMountSurface(settings, coreSettings)) {
      clearSurface();
      return;
    }
    const surfaceId = options.panel && panelOpen ? options.panel.surfaceId : options.surfaceId;
    const point = options.panel && panelOpen ? options.panel.mountPoint(settings) : options.mountPoint(settings);
    const mountKey = `${surfaceId}:${point}`;
    if (inFlightMounts.has(mountKey))
      return;
    if (handle && mountedPoint === `${surfaceId}:${point}`) {
      try {
        handle.update?.(props(surfaceId));
      } catch (error) {
        clearSurface();
        throw error;
      }
      return;
    }
    clearSurface();
    inFlightMounts.add(mountKey);
    try {
      const root = host.ui.mount(asMount(point));
      generation += 1;
      handle = host.components.mountHostSurface(root, surfaceId, props(surfaceId));
      mountedPoint = `${surfaceId}:${point}`;
      if (surfaceId === "connections_picker.panel" || surfaceId === "activated_lore.panel") {
        eventStop = handle.on?.("command", (payload) => {
          if (!ownsCommand(payload, surfaceId, "close", generation))
            return;
          panelOpen = false;
          reconcile();
        });
      } else if (options.panel && surfaceId === options.surfaceId) {
        eventStop = handle.on?.("command", (payload) => {
          if (!ownsCommand(payload, surfaceId, "open", generation))
            return;
          panelOpen = true;
          reconcile();
        });
      }
    } catch (error) {
      clearSurface();
      throw error;
    } finally {
      inFlightMounts.delete(mountKey);
    }
  };
  const reconcile = () => {
    if (!running || !context || !settings || !options.enabled(settings)) {
      panelOpen = false;
      clearQuickToolbarAction();
      clearLauncher();
      clearSurface();
      return;
    }
    const host = hostApi();
    if (!host)
      return;
    mountQuickToolbarAction(host);
    mountLauncher(host);
    mountSurface(host);
  };
  const stopModule = () => {
    running = false;
    watchStop?.();
    watchStop = undefined;
    clearLauncher();
    clearSurface();
    clearQuickToolbarAction();
    handledCommands.clear();
    panelOpen = false;
    settings = undefined;
    context = undefined;
  };
  return {
    id: options.id,
    async start(moduleContext) {
      if (running || !moduleContext)
        return;
      context = moduleContext;
      const settingsApi = moduleContext.settings;
      if (!settingsApi)
        throw new Error("SETTINGS_API_UNAVAILABLE");
      let canonical;
      let canonicalSettingsSeen = false;
      traceSettings("module:start", {
        moduleId: options.id,
        surfaceId: options.surfaceId,
        settingsKey: options.settingsKey,
        coreSettingsKey: options.coreSettingsKey
      });
      try {
        canonical = settingsApi.core.get(options.coreSettingsKey);
        canonicalSettingsSeen = canonical !== undefined;
        traceSettings("module:canonical-read", {
          moduleId: options.id,
          canonicalSettingsSeen,
          portraitDock: options.settingsKey === "portraitDockSettings" ? portraitDockSummary(canonical) : undefined
        });
      } catch {
        traceSettings("module:canonical-read:unsupported", { moduleId: options.id });
      }
      const saved = canonicalSettingsSeen ? undefined : await settingsApi.get(options.settingsKey);
      traceSettings("module:private-read", {
        moduleId: options.id,
        canonicalSettingsSeen,
        privateFound: saved !== undefined,
        portraitDock: options.settingsKey === "portraitDockSettings" ? portraitDockSummary(saved) : undefined
      });
      coreSettings = canonical;
      const source = canonical ?? saved;
      const normalized = {
        ...record(source) ?? {},
        ...options.normalize(source)
      };
      settings = normalized;
      traceSettings("module:normalized", {
        moduleId: options.id,
        canonicalSettingsSeen,
        enabled: options.enabled(normalized),
        portraitDock: options.settingsKey === "portraitDockSettings" ? portraitDockSummary(normalized) : undefined,
        normalizationChanged: !sameValue(source, normalized)
      });
      running = true;
      let stopLegacyWatch = () => {
        return;
      };
      if (canonicalSettingsSeen) {} else {
        const needsPrivateRepair = !sameValue(saved, normalized);
        const hostReady = settingsApi.core.isReady?.() ?? true;
        traceSettings("module:legacy-repair-decision", {
          moduleId: options.id,
          needsPrivateRepair,
          hostReady
        });
        if (needsPrivateRepair && hostReady) {
          await settingsApi.set(options.settingsKey, normalized);
          traceSettings("module:legacy-repair-committed", { moduleId: options.id });
        } else if (needsPrivateRepair) {
          traceSettings("module:legacy-repair-deferred", { moduleId: options.id });
        }
        stopLegacyWatch = settingsApi.watch(options.settingsKey, (value) => {
          if (!running || canonicalSettingsSeen)
            return;
          const next = { ...record(value) ?? {}, ...options.normalize(value) };
          const unchanged = sameValue(settings, next);
          traceSettings("module:private-watch", {
            moduleId: options.id,
            unchanged,
            portraitDock: options.settingsKey === "portraitDockSettings" ? portraitDockSummary(next) : undefined
          });
          if (unchanged)
            return;
          settings = next;
          reconcile();
        });
      }
      let stopCanonicalWatch = () => {
        return;
      };
      try {
        stopCanonicalWatch = settingsApi.core.watch(options.coreSettingsKey, (value) => {
          if (!running)
            return;
          if (!canonicalSettingsSeen) {
            canonicalSettingsSeen = true;
            traceSettings("module:canonical-watch-promoted", { moduleId: options.id });
            stopLegacyWatch();
            stopLegacyWatch = () => {
              return;
            };
          }
          const next = { ...record(value) ?? {}, ...options.normalize(value) };
          const nextCore = value;
          const mountBefore = !options.shouldMountSurface || !settings ? true : options.shouldMountSurface(settings, coreSettings);
          const mountAfter = !options.shouldMountSurface ? true : options.shouldMountSurface(next, nextCore);
          const unchanged = sameValue(settings, next);
          coreSettings = nextCore;
          traceSettings("module:canonical-watch", {
            moduleId: options.id,
            unchanged,
            portraitDock: options.settingsKey === "portraitDockSettings" ? portraitDockSummary(next) : undefined
          });
          if (unchanged && mountBefore === mountAfter)
            return;
          settings = next;
          reconcile();
        });
      } catch {}
      watchStop = () => {
        stopCanonicalWatch();
        stopLegacyWatch();
      };
      try {
        reconcile();
        traceSettings("module:reconciled", {
          moduleId: options.id,
          canonicalSettingsSeen,
          enabled: settings ? options.enabled(settings) : false,
          portraitDock: options.settingsKey === "portraitDockSettings" ? portraitDockSummary(settings) : undefined
        });
      } catch (error) {
        stopModule();
        throw error;
      }
    },
    stop() {
      stopModule();
    }
  };
}

// src/shared/settings.ts
var SUITE_IDENTIFIER = "lumiverse_suite";
var ENABLED_SETTING = "enabled";
var MODULE_ENABLE_DEFAULTS = Object.freeze(Object.fromEntries(MODULE_IDS.map((moduleId) => [moduleId, false])));
var MODULE_ENABLE_KEYS = Object.freeze(Object.fromEntries(MODULE_IDS.map((moduleId) => [moduleId, `spindle:${SUITE_IDENTIFIER}:${moduleId}:${ENABLED_SETTING}`])));
function assertSettingSegment(value, label) {
  if (value.length === 0 || value.trim() !== value || value.includes(":")) {
    throw new Error(`${label} must be a trimmed, non-empty segment without ":"`);
  }
}
function buildSettingPath(moduleId, setting) {
  if (!MODULE_IDS.includes(moduleId)) {
    throw new Error(`Unknown Lumiverse Suite module: ${moduleId}`);
  }
  assertSettingSegment(setting, "Setting key");
  return `${moduleId}:${setting}`;
}
function requireSuiteSettings(ctx) {
  if (!ctx.settings)
    throw new Error("SETTINGS_API_UNAVAILABLE");
  return ctx.settings;
}

// src/modules/lore_indicator/models.ts
var LORE_V4_ITEM_IDS = [
  "active-count",
  "token-estimate",
  "passes",
  "constant",
  "keyword",
  "vector",
  "lorebooks",
  "search",
  "grouping"
];

// src/modules/lore_indicator/settings-model.ts
var LORE_INDICATOR_SETTINGS_KEY = buildSettingPath("lore_indicator", "loreIndicatorSettings");
var LORE_INDICATOR_SETTINGS_VERSION = 1;
var LORE_INDICATOR_ORIGINS = ["constant", "sticky", "keyword", "vector"];
var LORE_INDICATOR_METADATA = [
  "book",
  "type",
  "tokens",
  "trigger",
  "position",
  "depth",
  "priority",
  "recursion"
];
var DEFAULT_ITEMS = LORE_V4_ITEM_IDS.map((id, order) => ({
  id,
  visible: order < 6,
  removed: false,
  mode: "iconText",
  order
}));
var DEFAULTS = {
  version: LORE_INDICATOR_SETTINGS_VERSION,
  enabled: true,
  variant: "v2-compact",
  iconSize: 16,
  textSize: 12,
  visibleMetadata: ["book", "type", "tokens", "trigger"],
  typeAppearance: {
    constant: { color: "#F59E0B", icon: "pin" },
    sticky: { color: "#EC4899", icon: "clock" },
    keyword: { color: "#3B82F6", icon: "key" },
    vector: { color: "#8B5CF6", icon: "search" }
  },
  v2: { activationMode: "click", bookDisplay: "grouped", markerMode: "letters", position: { x: 24, y: 24 } },
  v4: { items: DEFAULT_ITEMS, spacing: 8, groupBy: "lorebook", previewCount: 4 },
  v5: { keybind: "Ctrl+Shift+L", showShortcutHints: true, rect: { x: 80, y: 64, width: 760, height: 520 } }
};
function record2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function boundedNumber(value, fallback, min, max) {
  return finite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
function cloneSettings(value) {
  return {
    ...value,
    visibleMetadata: [...value.visibleMetadata],
    typeAppearance: {
      constant: { ...value.typeAppearance.constant },
      sticky: { ...value.typeAppearance.sticky },
      keyword: { ...value.typeAppearance.keyword },
      vector: { ...value.typeAppearance.vector }
    },
    v2: { ...value.v2, position: { ...value.v2.position } },
    v4: { ...value.v4, items: value.v4.items.map((item) => ({ ...item })) },
    v5: { ...value.v5, rect: { ...value.v5.rect } }
  };
}
function defaultLoreIndicatorSettings() {
  return cloneSettings(DEFAULTS);
}
var VARIANTS = new Set(["v2-compact", "v4-bottom-strip", "v5-command-palette"]);
var METADATA = new Set(LORE_INDICATOR_METADATA);
function normalizeLoreIndicatorSettings(value) {
  const out = defaultLoreIndicatorSettings();
  if (!record2(value))
    return out;
  if (typeof value.enabled === "boolean")
    out.enabled = value.enabled;
  if (typeof value.variant === "string" && VARIANTS.has(value.variant))
    out.variant = value.variant;
  out.iconSize = boundedNumber(value.iconSize, out.iconSize, 10, 40);
  out.textSize = boundedNumber(value.textSize, out.textSize, 9, 24);
  if (Array.isArray(value.visibleMetadata)) {
    out.visibleMetadata = [...new Set(value.visibleMetadata.filter((item) => typeof item === "string" && METADATA.has(item)))];
  }
  const typeAppearance = record2(value.typeAppearance) ? value.typeAppearance : value.entryTypeAppearance;
  if (record2(typeAppearance)) {
    for (const origin of LORE_INDICATOR_ORIGINS) {
      const appearance = typeAppearance[origin];
      if (!record2(appearance))
        continue;
      if (typeof appearance.color === "string" && /^#[0-9a-f]{6}$/i.test(appearance.color))
        out.typeAppearance[origin].color = appearance.color;
      if (typeof appearance.icon === "string" && /^[a-z][a-z0-9-]{0,31}$/i.test(appearance.icon))
        out.typeAppearance[origin].icon = appearance.icon;
    }
  }
  const v2 = record2(value.v2) ? value.v2 : null;
  if (v2?.activationMode === "hover" || v2?.activationMode === "click")
    out.v2.activationMode = v2.activationMode;
  else if (value.v2ActivationMode === "hover" || value.v2ActivationMode === "click")
    out.v2.activationMode = value.v2ActivationMode;
  if (v2?.bookDisplay === "grouped" || v2?.bookDisplay === "first-only" || v2?.bookDisplay === "markers")
    out.v2.bookDisplay = v2.bookDisplay;
  else if (value.v2BookDisplay === "grouped" || value.v2BookDisplay === "first-only" || value.v2BookDisplay === "markers")
    out.v2.bookDisplay = value.v2BookDisplay;
  if (v2?.markerMode === "letters" || v2?.markerMode === "icons")
    out.v2.markerMode = v2.markerMode;
  if (record2(v2?.position) && finite(v2.position.x) && finite(v2.position.y))
    out.v2.position = { x: v2.position.x, y: v2.position.y };
  const v4 = record2(value.v4) ? value.v4 : null;
  if (v4) {
    out.v4.spacing = boundedNumber(v4.spacing, boundedNumber(value.v4Spacing, out.v4.spacing, 0, 32), 0, 32);
    out.v4.previewCount = Math.round(boundedNumber(v4.previewCount, boundedNumber(value.v4BookPreviewCount, out.v4.previewCount, 1, 24), 1, 24));
    if (v4.groupBy === "lorebook" || v4.groupBy === "type" || v4.groupBy === "none")
      out.v4.groupBy = v4.groupBy;
    else if (value.v4GroupBy === "lorebook" || value.v4GroupBy === "type" || value.v4GroupBy === "none")
      out.v4.groupBy = value.v4GroupBy;
    if (Array.isArray(v4.items)) {
      const persisted = new Map;
      for (const item of v4.items)
        if (record2(item) && typeof item.id === "string" && !persisted.has(item.id))
          persisted.set(item.id, item);
      out.v4.items = LORE_V4_ITEM_IDS.map((id, index) => {
        const item = persisted.get(id);
        return {
          id,
          visible: typeof item?.visible === "boolean" ? item.visible : out.v4.items[index].visible,
          removed: typeof item?.removed === "boolean" ? item.removed : false,
          mode: item?.mode === "icon" ? "icon" : "iconText",
          order: finite(item?.order) ? item.order : index
        };
      }).sort((a, b) => a.order - b.order);
    }
  } else {
    out.v4.spacing = boundedNumber(value.v4Spacing, out.v4.spacing, 0, 32);
    out.v4.previewCount = Math.round(boundedNumber(value.v4BookPreviewCount, out.v4.previewCount, 1, 24));
    if (value.v4GroupBy === "lorebook" || value.v4GroupBy === "type" || value.v4GroupBy === "none")
      out.v4.groupBy = value.v4GroupBy;
  }
  if (!Array.isArray(v4?.items) && Array.isArray(value.v4Items)) {
    out.v4.items = normalizeLoreIndicatorSettings({ v4: { items: value.v4Items } }).v4.items;
  }
  const v5 = record2(value.v5) ? value.v5 : null;
  if (v5) {
    if (typeof v5.keybind === "string" && v5.keybind.trim().length <= 64)
      out.v5.keybind = v5.keybind.trim();
    else if (typeof value.v5Keybind === "string" && value.v5Keybind.trim().length <= 64)
      out.v5.keybind = value.v5Keybind.trim();
    if (typeof v5.showShortcutHints === "boolean")
      out.v5.showShortcutHints = v5.showShortcutHints;
    else if (typeof value.v5ShowShortcutHints === "boolean")
      out.v5.showShortcutHints = value.v5ShowShortcutHints;
    if (record2(v5.rect) && finite(v5.rect.x) && finite(v5.rect.y) && finite(v5.rect.width) && finite(v5.rect.height) && v5.rect.width > 0 && v5.rect.height > 0) {
      out.v5.rect = { x: v5.rect.x, y: v5.rect.y, width: v5.rect.width, height: v5.rect.height };
    }
  } else {
    if (typeof value.v5Keybind === "string" && value.v5Keybind.trim().length <= 64)
      out.v5.keybind = value.v5Keybind.trim();
    if (typeof value.v5ShowShortcutHints === "boolean")
      out.v5.showShortcutHints = value.v5ShowShortcutHints;
  }
  return out;
}

// src/modules/lore_indicator/index.ts
function createLoreIndicatorModule(_context) {
  return createProductivityHostSurfaceModule({
    id: "lore_indicator",
    surfaceId: "activated_lore.indicator",
    settingsKey: LORE_INDICATOR_SETTINGS_KEY,
    coreSettingsKey: "loreIndicatorSettings",
    normalize: normalizeLoreIndicatorSettings,
    enabled: (settings) => settings.enabled,
    mountPoint: () => "chat_bottom_dock",
    panel: {
      surfaceId: "activated_lore.panel",
      mountPoint: () => "chat_bottom_dock"
    }
  });
}

// src/modules/quick_toolbar/settings-model.ts
var QUICK_TOOLBAR_SETTINGS_KEY = buildSettingPath("quick_toolbar", "quickToolbarSettings");
var QUICK_TOOLBAR_SETTINGS_VERSION = 2;
var QUICK_TOOLBAR_RECT_VERSION = 1;
var DEFAULTS2 = {
  version: QUICK_TOOLBAR_SETTINGS_VERSION,
  enabled: true,
  variant: "v2",
  rectVersion: QUICK_TOOLBAR_RECT_VERSION,
  rect: { x: 24, y: 24, width: 420, height: 56 },
  rotation: 0,
  scale: 1,
  actionOrder: [],
  hiddenActionIds: [],
  modalRestore: { modalRestoreHandle: false, openInModal: false, restoreLastPosition: true },
  v1: { orientation: "horizontal", showLabels: true },
  v2: { density: "comfortable", grouped: true, showSearch: true }
};
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finite2(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function readRect(value) {
  if (!isRecord(value) || !finite2(value.x) || !finite2(value.y) || !finite2(value.width) || !finite2(value.height))
    return;
  if (value.width < 0 || value.height < 0)
    return;
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}
function copySettings(settings) {
  return {
    ...settings,
    rect: { ...settings.rect },
    actionOrder: [...settings.actionOrder],
    hiddenActionIds: [...settings.hiddenActionIds],
    modalRestore: { ...settings.modalRestore },
    v1: { ...settings.v1 },
    v2: { ...settings.v2 }
  };
}
function defaultQuickToolbarSettings() {
  return copySettings(DEFAULTS2);
}
function normalizeQuickToolbarSettings(value) {
  if (!isRecord(value))
    return defaultQuickToolbarSettings();
  const result = defaultQuickToolbarSettings();
  for (const [key, field] of Object.entries(value)) {
    if (!(key in result))
      result[key] = field;
  }
  if (typeof value.enabled === "boolean")
    result.enabled = value.enabled;
  if (value.variant === "v1" || value.variant === "v1-free")
    result.variant = "v1";
  if (value.variant === "v2" || value.variant === "v2-settings-adjacent")
    result.variant = "v2";
  const rect = readRect(value.rect);
  const persistedRectVersion = value.rectVersion;
  if ((persistedRectVersion === 0 || persistedRectVersion === QUICK_TOOLBAR_RECT_VERSION) && rect) {
    result.rect = rect;
  }
  const rotation = finite2(value.rotation) ? value.rotation : value.rotationDeg;
  if (finite2(rotation))
    result.rotation = (rotation % 360 + 360) % 360;
  if (finite2(value.scale) && value.scale >= 0.5 && value.scale <= 2)
    result.scale = value.scale;
  const actionOrder = Array.isArray(value.actionOrder) ? value.actionOrder : value.iconOrder;
  if (Array.isArray(actionOrder)) {
    result.actionOrder = [...new Set(actionOrder.filter((item) => typeof item === "string" && item.trim().length > 0))];
  }
  if (Array.isArray(value.hiddenActionIds)) {
    result.hiddenActionIds = [...new Set(value.hiddenActionIds.filter((item) => typeof item === "string" && item.trim().length > 0))];
  } else if (Array.isArray(value.visibleTabIds)) {
    const visibleIds = value.visibleTabIds.filter((item) => typeof item === "string" && item.trim().length > 0);
    const visible = new Set(visibleIds);
    result.actionOrder = [...new Set([...result.actionOrder, ...visibleIds])];
    result.hiddenActionIds = result.actionOrder.filter((item) => !visible.has(item));
  }
  if (isRecord(value.modalRestore)) {
    if (typeof value.modalRestore.modalRestoreHandle === "boolean")
      result.modalRestore.modalRestoreHandle = value.modalRestore.modalRestoreHandle;
    if (typeof value.modalRestore.openInModal === "boolean")
      result.modalRestore.openInModal = value.modalRestore.openInModal;
    if (typeof value.modalRestore.restoreLastPosition === "boolean")
      result.modalRestore.restoreLastPosition = value.modalRestore.restoreLastPosition;
  }
  if (typeof value.modalRestoreHandle === "boolean")
    result.modalRestore.modalRestoreHandle = value.modalRestoreHandle;
  if (isRecord(value.v1)) {
    if (value.v1.orientation === "horizontal" || value.v1.orientation === "vertical")
      result.v1.orientation = value.v1.orientation;
    if (typeof value.v1.showLabels === "boolean")
      result.v1.showLabels = value.v1.showLabels;
  }
  if (value.orientation === "horizontal" || value.orientation === "vertical")
    result.v1.orientation = value.orientation;
  if (typeof value.labelVisible === "boolean")
    result.v1.showLabels = value.labelVisible;
  if (isRecord(value.v2)) {
    if (value.v2.density === "comfortable" || value.v2.density === "compact")
      result.v2.density = value.v2.density;
    if (typeof value.v2.grouped === "boolean")
      result.v2.grouped = value.v2.grouped;
    if (typeof value.v2.showSearch === "boolean")
      result.v2.showSearch = value.v2.showSearch;
  }
  if (value.v2Density === "comfortable" || value.v2Density === "compact")
    result.v2.density = value.v2Density;
  return result;
}

// src/modules/quick_toolbar/index.ts
function createQuickToolbarModule(_context) {
  return createProductivityHostSurfaceModule({
    id: "quick_toolbar",
    surfaceId: "quick_toolbar.workspace",
    settingsKey: QUICK_TOOLBAR_SETTINGS_KEY,
    coreSettingsKey: "quickToolbarSettings",
    normalize: normalizeQuickToolbarSettings,
    enabled: (settings) => settings.enabled,
    mountPoint: (settings) => settings.variant === "v2" ? "chat_top_dock" : "chat_surface_side",
    shouldMountSurface: (settings, coreSettings) => {
      const core = coreSettings && typeof coreSettings === "object" ? coreSettings : undefined;
      if (settings.variant === "v2" && core?.quickToolbarPlacement === "chat_top_dock")
        return false;
      return true;
    }
  });
}

// src/modules/chat_controls/model.ts
var CHAT_CONTROLS_RULES_KEY = buildSettingPath("chat_controls", "rules");
var CHAT_CONTROLS_RULES_VERSION = 1;
var ADMITTED_MOUNTS = new Set([
  "chat_header_left",
  "chat_header_center",
  "chat_header_right",
  "chat_top_dock",
  "chat_bottom_dock"
]);
var SEMANTIC_ATTRIBUTES = new Set([
  "data-prism-toolbar-button",
  "data-vn-header-launcher",
  "data-toolbar-action",
  "aria-label",
  "title"
]);
var VALUELESS_ATTRIBUTES = new Set(["data-prism-toolbar-button", "data-vn-header-launcher"]);
var RESERVED_OWNERS = new Set(["lumiverse_suite", "lumiverse", "quick_toolbar"]);
var OWNER_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
var VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 _.:/-]{0,63}$/;
var UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
var CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
var RESERVED_RULE_IDS = new Set(["__proto__", "constructor", "prototype"]);
function isRecord2(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function validOwner(value) {
  return typeof value === "string" && OWNER_PATTERN.test(value) && !RESERVED_OWNERS.has(value);
}
function validMount(value) {
  return typeof value === "string" && ADMITTED_MOUNTS.has(value);
}
function validSemanticAttribute(value) {
  return typeof value === "string" && SEMANTIC_ATTRIBUTES.has(value);
}
function validSemanticValue(value) {
  if (typeof value !== "string")
    return false;
  if (value.length === 0 || value.length > 64 || value !== value.trim())
    return false;
  if (!VALUE_PATTERN.test(value))
    return false;
  if (UUID_PATTERN.test(value))
    return false;
  if (/^\d+$/.test(value))
    return false;
  return true;
}
function normalizeControlTargetDescriptor(raw) {
  if (!isRecord2(raw))
    return;
  if (!validOwner(raw.ownerIdentifier))
    return;
  if (!validMount(raw.mount))
    return;
  if (raw.kind !== "control" && raw.kind !== "single-control-host")
    return;
  if (!validSemanticAttribute(raw.semanticAttribute))
    return;
  const semanticAttribute = raw.semanticAttribute;
  if (VALUELESS_ATTRIBUTES.has(semanticAttribute)) {
    if (raw.semanticValue !== undefined)
      return;
    return { ownerIdentifier: raw.ownerIdentifier, mount: raw.mount, kind: raw.kind, semanticAttribute };
  }
  if (!validSemanticValue(raw.semanticValue))
    return;
  return { ownerIdentifier: raw.ownerIdentifier, mount: raw.mount, kind: raw.kind, semanticAttribute, semanticValue: raw.semanticValue };
}
function normalizeChatControlRule(raw) {
  if (!isRecord2(raw))
    return;
  const { id, enabled, label } = raw;
  if (typeof id !== "string" || id.length === 0 || id.length > 128 || id !== id.trim() || CONTROL_CHARS.test(id) || RESERVED_RULE_IDS.has(id))
    return;
  if (typeof enabled !== "boolean")
    return;
  if (typeof label !== "string" || label.length === 0 || label.length > 200 || label !== label.trim() || CONTROL_CHARS.test(label))
    return;
  const target = normalizeControlTargetDescriptor(raw.target);
  if (!target)
    return;
  return { id, enabled, label, target };
}
function chatControlTargetSignature(target) {
  return [target.ownerIdentifier, target.mount, target.kind, target.semanticAttribute, target.semanticValue ?? ""].join("\x00");
}
function normalizeChatControlRules(raw) {
  const empty = { schemaVersion: CHAT_CONTROLS_RULES_VERSION, rules: [] };
  if (!isRecord2(raw) || !Array.isArray(raw.rules))
    return empty;
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== CHAT_CONTROLS_RULES_VERSION)
    return empty;
  const candidates = [];
  const groups = new Map;
  const order = [];
  for (const entry of raw.rules) {
    const rule = normalizeChatControlRule(entry);
    if (!rule)
      continue;
    let group = groups.get(rule.id);
    if (!group) {
      group = [];
      groups.set(rule.id, group);
      order.push(rule.id);
    }
    group.push(rule);
  }
  for (const id of order) {
    const group = groups.get(id);
    const first = group[0];
    const identical = group.every((rule) => rule.enabled === first.enabled && rule.label === first.label && chatControlTargetSignature(rule.target) === chatControlTargetSignature(first.target));
    if (group.length > 1 && !identical)
      continue;
    candidates.push(first);
  }
  const signatureCounts = new Map;
  for (const rule of candidates) {
    const signature = chatControlTargetSignature(rule.target);
    signatureCounts.set(signature, (signatureCounts.get(signature) ?? 0) + 1);
  }
  const rules = candidates.filter((rule) => (signatureCounts.get(chatControlTargetSignature(rule.target)) ?? 0) === 1);
  return { schemaVersion: CHAT_CONTROLS_RULES_VERSION, rules };
}
function toChatControlRulesPayload(rules) {
  return {
    schemaVersion: CHAT_CONTROLS_RULES_VERSION,
    rules: rules.map((rule) => ({
      id: rule.id,
      enabled: rule.enabled,
      label: rule.label,
      target: { ...rule.target }
    }))
  };
}

// src/modules/chat_controls/runtime.ts
var MOUNTS = [
  ["chat_header_left", ":header-left"],
  ["chat_header_center", ":header-center"],
  ["chat_header_right", ":header-right"],
  ["chat_top_dock", ":top-dock"],
  ["chat_bottom_dock", ":bottom-dock"]
];
var MARKER = "data-lcs-compact-slot";
var HIDDEN_MARKER = "data-lcs-hidden-control";
var COMPACT_CSS = `
[data-spindle-mount="chat_top_dock"][data-dock-request="strip"] > [data-lcs-compact-slot="1"] {
  flex: 0 0 auto !important;
  width: auto !important;
  min-width: 0 !important;
  max-width: 100% !important;
  order: 0 !important;
}`;
var HIDDEN_CONTROL_CSS = "[data-lcs-hidden-control]{display:none !important}";
var RECOGNITION_ATTRIBUTES = [
  "data-spindle-ext-id",
  "data-spindle-extension-root",
  "data-spindle-ext",
  "data-spindle-extension-id",
  "data-spindle-mount",
  "data-spindle-host-surface",
  "data-surface-id",
  "data-component",
  "data-quick-toolbar-dock",
  "data-fill-screen",
  "data-fill-top-dock",
  "data-full-width",
  "data-panel",
  "data-rail",
  "data-workspace",
  "data-message-id",
  "role",
  "contenteditable",
  "style",
  "hidden",
  "data-toolbar-action",
  "data-prism-toolbar-button",
  "data-prism-save-status",
  "data-vn-header-launcher",
  "aria-label",
  "title",
  "tabindex"
];
var OWNERSHIP_ATTRIBUTES = [
  "data-spindle-extension-root",
  "data-spindle-ext",
  "data-spindle-extension-id",
  "data-spindle-ext-id"
];
var INTERACTIVE_ROLES = new Set([
  "button",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "tab",
  "checkbox",
  "radio",
  "switch",
  "textbox",
  "searchbox",
  "slider",
  "spinbutton",
  "combobox"
]);
var SHARED_ROOT_ATTRIBUTES = [
  "data-component",
  "data-spindle-host-surface",
  "data-surface-id",
  "data-quick-toolbar-dock",
  "data-panel",
  "data-rail",
  "data-workspace",
  "data-spindle-mount",
  "data-message-id"
];
var FILL_ATTRIBUTES = ["data-fill-screen", "data-fill-top-dock", "data-full-width"];
function hasDecoratorUI(value) {
  return typeof value === "object" && value !== null && "registerDomDecorator" in value && typeof value.registerDomDecorator === "function";
}
function isHTMLElement(value) {
  if (typeof value !== "object" || value === null || !("ownerDocument" in value))
    return false;
  const doc = value.ownerDocument;
  if (typeof doc !== "object" || doc === null || !("defaultView" in doc))
    return false;
  const view = doc.defaultView;
  return typeof view === "object" && view !== null && "HTMLElement" in view && typeof view.HTMLElement === "function" && value instanceof view.HTMLElement;
}
function isOwnedRoot(element) {
  return ["data-spindle-extension-root", "data-spindle-ext", "data-spindle-extension-id"].some((attribute) => element.hasAttribute(attribute));
}
function hasOwnershipBoundary(element) {
  return OWNERSHIP_ATTRIBUTES.some((attribute) => element.hasAttribute(attribute));
}
function validAnchor(root, context, mount, suffix) {
  if (typeof context !== "object" || context === null)
    return false;
  const node = context.node;
  return isHTMLElement(root) && isHTMLElement(node) && root.isConnected && node.isConnected && root !== node && root.ownerDocument === node.ownerDocument && root.parentElement === node && context.mount === mount && typeof context.scope === "string" && context.scope.startsWith("chat:") && context.scope.endsWith(suffix) && context.scope.length > "chat:".length + suffix.length && node.getAttribute("data-spindle-mount") === mount && node.getAttribute("data-spindle-scope") === context.scope && !isOwnedRoot(node) && !node.hasAttribute("data-spindle-ext-id");
}
function prohibited(element) {
  if (element.matches("dialog,form,input,textarea,select,iframe,section,article,main,aside,nav,details"))
    return true;
  if (element.hasAttribute("contenteditable") || element.hidden)
    return true;
  if ([
    "data-spindle-mount",
    "data-spindle-host-surface",
    "data-surface-id",
    "data-quick-toolbar-dock",
    "data-panel",
    "data-rail",
    "data-workspace",
    "data-message-id"
  ].some((attribute) => element.hasAttribute(attribute)))
    return true;
  if (["data-fill-screen", "data-fill-top-dock", "data-full-width"].some((attribute) => element.hasAttribute(attribute) && element.getAttribute(attribute) !== "0"))
    return true;
  if (element.hasAttribute("data-component"))
    return true;
  const role = element.getAttribute("role");
  if (role && !["toolbar", "group", "button", "img", "status"].includes(role))
    return true;
  const style = element.style;
  return style.width === "100%" || style.minWidth === "100%" || Number.parseFloat(style.flexGrow) > 0 || /^(?:1|auto)(?:\s|$)/.test(style.flex) || ["fixed", "absolute"].includes(style.position) || style.flexDirection.startsWith("column") || style.display === "none" || style.display === "contents";
}
function noLooseText(element) {
  return [...element.childNodes].every((node) => node.nodeType !== 3 || !node.textContent?.trim());
}
function canonicalOrSharedRoot(element) {
  if (SHARED_ROOT_ATTRIBUTES.some((attribute) => element.hasAttribute(attribute)))
    return true;
  return FILL_ATTRIBUTES.some((attribute) => element.hasAttribute(attribute) && element.getAttribute(attribute) !== "0");
}
function validButton(button, attribute) {
  if (button.tagName !== "BUTTON" || prohibited(button) || OWNERSHIP_ATTRIBUTES.some((attribute) => button.hasAttribute(attribute)) || attribute && !button.getAttribute(attribute)?.trim())
    return false;
  const nodes = [...button.children];
  let count = 0;
  while (nodes.length) {
    const node = nodes.pop();
    if (++count > 32 || !["SPAN", "SVG", "PATH", "G", "CIRCLE", "RECT", "LINE", "POLYLINE", "POLYGON", "TITLE", "I", "B", "STRONG"].includes(node.tagName.toUpperCase()))
      return false;
    if (isHTMLElement(node) && prohibited(node))
      return false;
    if (OWNERSHIP_ATTRIBUTES.some((attribute) => node.hasAttribute(attribute)))
      return false;
    if (node.hasAttribute("tabindex") || node.hasAttribute("contenteditable"))
      return false;
    const role = node.getAttribute("role");
    if (role && INTERACTIVE_ROLES.has(role.toLowerCase()))
      return false;
    nodes.push(...node.children);
  }
  return true;
}
function validStatusIndicator(element) {
  if (!isHTMLElement(element) || prohibited(element))
    return false;
  if (element.tagName === "SPAN")
    return element.children.length === 0;
  return element.tagName === "BUTTON" && validButton(element);
}
function validShadowLauncher(host) {
  const shadow = host.shadowRoot;
  if (!shadow)
    return false;
  const shadowChildren = [...shadow.children];
  const styleCount = shadowChildren.filter((child) => child.tagName === "STYLE").length;
  const buttons = shadowChildren.filter((child) => child.tagName === "BUTTON");
  return styleCount + buttons.length === shadowChildren.length && buttons.length === 1 && isHTMLElement(buttons[0]) && validButton(buttons[0]) && [...shadow.childNodes].every((node) => node.nodeType !== 3 || !node.textContent?.trim());
}
function resolveCompactChatControlSlot(slot) {
  if (!isHTMLElement(slot) || !slot.isConnected || !isOwnedRoot(slot) || prohibited(slot) || !["DIV", "SPAN"].includes(slot.tagName))
    return;
  const host = slot.parentElement;
  const scope = host?.getAttribute("data-spindle-scope");
  if (!host || host.getAttribute("data-spindle-mount") !== "chat_top_dock" || isOwnedRoot(host) || host.hasAttribute("data-spindle-ext-id") || !scope?.startsWith("chat:") || !scope.endsWith(":top-dock") || scope.length <= "chat::top-dock".length)
    return;
  const owner = slot.getAttribute("data-spindle-ext-id");
  if (!owner || !/^[a-z][a-z0-9_]*$/.test(owner) || owner === "lumiverse_suite" || !noLooseText(slot))
    return;
  let group = slot;
  for (let depth = 0;depth < 3 && group.children.length === 1; depth++) {
    const child = group.firstElementChild;
    if (!isHTMLElement(child) || prohibited(child) || hasOwnershipBoundary(child))
      return;
    if (!["DIV", "SPAN"].includes(child.tagName) || child.hasAttribute("data-vn-header-launcher"))
      break;
    if (!noLooseText(child))
      return;
    group = child;
  }
  const children = [...group.children];
  if (children.length === 0 || children.length > 12 || !noLooseText(group))
    return;
  if (owner === "visual_novel_preview") {
    const launcher = children[0];
    if (children.length !== 1 || !isHTMLElement(launcher) || launcher.tagName !== "SPAN" || !launcher.hasAttribute("data-vn-header-launcher") || prohibited(launcher) || hasOwnershipBoundary(launcher) || launcher.childNodes.length !== 0)
      return;
    return validShadowLauncher(launcher) ? slot : undefined;
  }
  if (owner === "prism") {
    const buttons = children.filter((child) => child.hasAttribute("data-prism-toolbar-button"));
    const statuses = children.filter((child) => child.hasAttribute("data-prism-save-status"));
    return buttons.length === 1 && statuses.length <= 1 && buttons.length + statuses.length === children.length && isHTMLElement(buttons[0]) && validButton(buttons[0]) && statuses.every((status) => isHTMLElement(status) && validStatusIndicator(status)) ? slot : undefined;
  }
  const compactGroup = group.getAttribute("role") === "toolbar" || ["flex", "inline-flex"].includes(group.style.display);
  const actions = new Set;
  if (!compactGroup || !children.every((child) => {
    if (!isHTMLElement(child) || !validButton(child, "data-toolbar-action"))
      return false;
    const action = child.getAttribute("data-toolbar-action").trim();
    if (actions.has(action))
      return false;
    actions.add(action);
    return true;
  }))
    return;
  return slot;
}
function findOwnerRoots(mountNode, ownerIdentifier) {
  const roots = [];
  for (const child of mountNode.children) {
    if (!isHTMLElement(child))
      continue;
    if (child.getAttribute("data-spindle-ext-id") !== ownerIdentifier)
      continue;
    if (!isOwnedRoot(child) || canonicalOrSharedRoot(child) || prohibited(child))
      continue;
    roots.push(child);
  }
  return roots;
}
function collectSemanticCandidates(ownerRoot, descriptor) {
  const { semanticAttribute, semanticValue } = descriptor;
  const results = [];
  const queue = [];
  for (const child of ownerRoot.children)
    if (isHTMLElement(child))
      queue.push({ node: child, depth: 1 });
  let visited = 0;
  while (queue.length) {
    if (++visited > 64)
      break;
    const { node, depth } = queue.shift();
    if (canonicalOrSharedRoot(node) || prohibited(node) || hasOwnershipBoundary(node))
      continue;
    const value = node.getAttribute(semanticAttribute);
    if (semanticValue === undefined ? value !== null : value === semanticValue) {
      if (validateTargetCandidate(node, descriptor, ownerRoot))
        results.push(node);
      continue;
    }
    if (depth >= 4)
      continue;
    for (const child of node.children)
      if (isHTMLElement(child))
        queue.push({ node: child, depth: depth + 1 });
  }
  return results;
}
function validateTargetCandidate(candidate, descriptor, ownerRoot) {
  if (!candidate.isConnected || !ownerRoot.isConnected)
    return false;
  if (candidate.ownerDocument !== ownerRoot.ownerDocument)
    return false;
  if (candidate === ownerRoot)
    return false;
  if (canonicalOrSharedRoot(candidate) || prohibited(candidate) || hasOwnershipBoundary(candidate))
    return false;
  if (descriptor.kind === "control") {
    return descriptor.semanticValue === undefined ? validButton(candidate) : validButton(candidate, descriptor.semanticAttribute);
  }
  if (candidate.children.length !== 0 || !noLooseText(candidate))
    return false;
  return validShadowLauncher(candidate);
}
function resolveValidatedTargets(mountNode, descriptor) {
  const targets = [];
  const seen = new Set;
  for (const ownerRoot of findOwnerRoots(mountNode, descriptor.ownerIdentifier)) {
    for (const candidate of collectSemanticCandidates(ownerRoot, descriptor)) {
      if (seen.has(candidate))
        continue;
      seen.add(candidate);
      targets.push(candidate);
    }
  }
  return targets;
}
function createChatControlsRuntime(context) {
  const anchors = new Map;
  const lifetimes = new Map;
  const marked = new Set;
  const hiddenOwned = new Map;
  const subscribers = new Set;
  let observer;
  let disposers = [];
  let unsubscribe;
  let settingsUnsubscribe;
  let hiddenStyleDispose;
  let started;
  let destroyed = false;
  let active = false;
  let generation = 0;
  let queuedGeneration;
  let committedRules = [];
  let draftRules = [];
  let appliedRules = [];
  let statuses = Object.create(null);
  let saving = false;
  let unsaved = false;
  let errorMessage;
  let armed = false;
  let available = false;
  let baselineReady = false;
  let editRevision = 0;
  let committedRevision = 0;
  let settingsRevision = 0;
  let writeGeneration = 0;
  let saveChain = Promise.resolve();
  let lastSignature = "";
  const sameRules = (left, right) => left.length === right.length && left.every((rule, index) => {
    const other = right[index];
    return !!other && rule.id === other.id && rule.enabled === other.enabled && rule.label === other.label && chatControlTargetSignature(rule.target) === chatControlTargetSignature(other.target);
  });
  const snapshot = () => ({
    rules: draftRules.map((rule) => ({ ...rule, target: { ...rule.target } })),
    statuses: { ...statuses },
    saving,
    unsaved,
    error: errorMessage,
    armed,
    available
  });
  const notify = (force = false) => {
    const state = snapshot();
    const signature = JSON.stringify([
      state.rules.map((rule) => [rule.id, rule.enabled, rule.label, chatControlTargetSignature(rule.target)]),
      Object.entries(state.statuses).sort(([left], [right]) => left.localeCompare(right)),
      state.saving,
      state.unsaved,
      state.error ?? "",
      state.armed,
      state.available
    ]);
    if (!force && signature === lastSignature)
      return;
    lastSignature = signature;
    for (const listener of [...subscribers]) {
      try {
        listener(state);
      } catch {}
    }
  };
  const ensureHiddenStyle = () => {
    if (hiddenStyleDispose)
      return true;
    try {
      hiddenStyleDispose = context.styles.add(HIDDEN_CONTROL_CSS, { scope: "global" });
      return true;
    } catch {
      hiddenStyleDispose = undefined;
      return false;
    }
  };
  const disposeHiddenStyle = () => {
    const dispose = hiddenStyleDispose;
    hiddenStyleDispose = undefined;
    if (dispose) {
      try {
        dispose();
      } catch {}
    }
  };
  const markHidden = (element) => {
    if (hiddenOwned.has(element) || element.hasAttribute(HIDDEN_MARKER))
      return;
    if (!ensureHiddenStyle())
      return;
    element.setAttribute(HIDDEN_MARKER, "1");
    hiddenOwned.set(element, "1");
  };
  const unmarkHidden = (element) => {
    const owned = hiddenOwned.get(element);
    if (owned === undefined)
      return;
    hiddenOwned.delete(element);
    if (element.getAttribute(HIDDEN_MARKER) === owned)
      element.removeAttribute(HIDDEN_MARKER);
  };
  const removeAllHidden = () => {
    for (const element of [...hiddenOwned.keys()])
      unmarkHidden(element);
  };
  const isVerifiedHidden = (element) => {
    if (!hiddenOwned.has(element))
      return false;
    const view = element.ownerDocument?.defaultView;
    if (!view || typeof view.getComputedStyle !== "function")
      return false;
    try {
      return view.getComputedStyle(element).display === "none";
    } catch {
      return false;
    }
  };
  const unmark = (slot) => {
    if (slot.getAttribute(MARKER) === "1")
      slot.removeAttribute(MARKER);
    marked.delete(slot);
  };
  const disable = () => {
    active = false;
    available = false;
    baselineReady = false;
    armed = false;
    queuedGeneration = undefined;
    observer?.disconnect();
    anchors.clear();
    lifetimes.clear();
    for (const slot of marked)
      unmark(slot);
    removeAllHidden();
    disposeHiddenStyle();
    statuses = Object.create(null);
    const old = disposers.splice(0).reverse();
    for (const dispose of old) {
      try {
        dispose();
      } catch {}
    }
    notify(true);
  };
  const retireLifetimeAnchors = (lifetime) => {
    if (!lifetime)
      return false;
    let removed = false;
    for (const [node, anchor] of [...anchors]) {
      if (anchor.lifetime === lifetime) {
        anchors.delete(node);
        removed = true;
      }
    }
    return removed;
  };
  const reconcileHiddenControls = () => {
    const union = new Set;
    if (!active)
      return union;
    const perRule = new Map;
    for (const rule of appliedRules) {
      if (!rule.enabled) {
        perRule.set(rule.id, []);
        continue;
      }
      const matched = [];
      const seen = new Set;
      for (const [node, anchor] of anchors) {
        if (anchor.mount !== rule.target.mount)
          continue;
        if (!validAnchor(anchor.root, anchor.context, anchor.mount, anchor.suffix))
          continue;
        for (const target of resolveValidatedTargets(node, rule.target)) {
          if (seen.has(target))
            continue;
          seen.add(target);
          matched.push(target);
        }
      }
      perRule.set(rule.id, matched);
      for (const target of matched)
        union.add(target);
    }
    for (const element of [...hiddenOwned.keys()])
      if (!union.has(element))
        unmarkHidden(element);
    for (const element of union)
      markHidden(element);
    const next = Object.create(null);
    for (const rule of appliedRules) {
      if (!rule.enabled) {
        next[rule.id] = "paused";
        continue;
      }
      const matched = perRule.get(rule.id) ?? [];
      next[rule.id] = matched.length === 0 ? "not-found" : matched.every(isVerifiedHidden) ? "hidden" : "paused";
    }
    statuses = next;
    notify();
    return union;
  };
  const reconcile = () => {
    if (!active || destroyed)
      return;
    observer?.disconnect();
    const compact = new Set;
    for (const [node, anchor] of anchors) {
      if (!validAnchor(anchor.root, anchor.context, anchor.mount, anchor.suffix)) {
        anchors.delete(node);
        continue;
      }
      observer ??= new MutationObserver(() => {
        if (!active || destroyed || queuedGeneration !== undefined)
          return;
        const current = generation;
        queuedGeneration = current;
        queueMicrotask(() => {
          if (queuedGeneration !== current)
            return;
          queuedGeneration = undefined;
          if (current === generation)
            reconcile();
        });
      });
      observer.observe(node, { childList: true });
      if (anchor.mount !== "chat_top_dock")
        continue;
      for (const child of node.children) {
        if (child === anchor.root)
          continue;
        const slot = resolveCompactChatControlSlot(child);
        if (slot)
          compact.add(slot);
      }
    }
    for (const slot of marked)
      if (!compact.has(slot))
        unmark(slot);
    for (const slot of compact) {
      if (!slot.hasAttribute(MARKER)) {
        slot.setAttribute(MARKER, "1");
        marked.add(slot);
      }
    }
    const hiddenTargets = reconcileHiddenControls();
    const subtreeTargets = new Set(compact);
    for (const target of hiddenTargets)
      subtreeTargets.add(target);
    const ancestorTargets = new Set;
    for (const target of hiddenTargets) {
      let ancestor = target.parentElement;
      while (ancestor && !anchors.has(ancestor)) {
        if (!subtreeTargets.has(ancestor))
          ancestorTargets.add(ancestor);
        ancestor = ancestor.parentElement;
      }
    }
    for (const target of subtreeTargets) {
      observer?.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: RECOGNITION_ATTRIBUTES });
    }
    for (const ancestor of ancestorTargets) {
      observer?.observe(ancestor, { attributes: true, attributeFilter: RECOGNITION_ATTRIBUTES });
    }
    notify(true);
  };
  const getPickerAnchors = () => !active || destroyed ? [] : [...anchors].filter(([, anchor]) => validAnchor(anchor.root, anchor.context, anchor.mount, anchor.suffix)).map(([node]) => node);
  const getPickerRoot = () => {
    for (const node of getPickerAnchors()) {
      const anchor = anchors.get(node);
      if (anchor.mount.startsWith("chat_header_") && isHTMLElement(anchor.root))
        return anchor.root;
    }
    return;
  };
  const listPickerCandidates = () => {
    const result = [];
    for (const node of getPickerAnchors()) {
      const mount = anchors.get(node).mount;
      for (const child of node.children) {
        if (!isHTMLElement(child) || !isOwnedRoot(child) || prohibited(child) || !noLooseText(child))
          continue;
        const ownerIdentifier = child.getAttribute("data-spindle-ext-id");
        if (!ownerIdentifier || ownerIdentifier === "lumiverse_suite")
          continue;
        let group = child;
        for (let depth = 0;depth < 3 && group.children.length === 1; depth++) {
          const next = group.firstElementChild;
          if (!isHTMLElement(next) || prohibited(next) || hasOwnershipBoundary(next))
            break;
          if (!["DIV", "SPAN"].includes(next.tagName) || next.hasAttribute("data-vn-header-launcher"))
            break;
          if (!noLooseText(next))
            break;
          group = next;
        }
        const controls = [...group.children];
        if (!controls.length || controls.length > 12 || !noLooseText(group) || prohibited(group) || !controls.every((control) => isHTMLElement(control) && (validButton(control) || control.tagName === "SPAN" && !prohibited(control) && (control.hasAttribute("data-prism-save-status") && validStatusIndicator(control) || control.hasAttribute("data-vn-header-launcher") && validShadowLauncher(control)))))
          continue;
        for (const control of controls) {
          if (!isHTMLElement(control) || control.hasAttribute("data-prism-save-status"))
            continue;
          const semanticAttribute = ownerIdentifier === "visual_novel_preview" && control.hasAttribute("data-vn-header-launcher") ? "data-vn-header-launcher" : ownerIdentifier === "prism" && control.hasAttribute("data-prism-toolbar-button") ? "data-prism-toolbar-button" : ["data-toolbar-action", "aria-label", "title"].find((attribute) => control.getAttribute(attribute)?.trim());
          if (!semanticAttribute)
            continue;
          const target = normalizeControlTargetDescriptor({
            ownerIdentifier,
            mount,
            kind: semanticAttribute === "data-vn-header-launcher" ? "single-control-host" : "control",
            semanticAttribute,
            ...["data-prism-toolbar-button", "data-vn-header-launcher"].includes(semanticAttribute) ? {} : { semanticValue: control.getAttribute(semanticAttribute) }
          });
          if (!target || !resolveValidatedTargets(node, target).includes(control))
            continue;
          const text = control.getAttribute("aria-label") || control.getAttribute("title") || control.textContent?.trim() || (target.kind === "single-control-host" ? "Visual novel preview" : target.semanticValue) || "Prism";
          result.push({ element: control, target, label: text.trim().replace(/\s+/g, " ").slice(0, 200), matches: 1 });
        }
      }
    }
    for (const candidate of result)
      candidate.matches = result.filter((other) => chatControlTargetSignature(other.target) === chatControlTargetSignature(candidate.target)).length;
    return result;
  };
  const describeControlPath = (path) => {
    const candidates = listPickerCandidates();
    for (const entry of path) {
      const candidate = candidates.find((item) => item.element === entry);
      if (candidate)
        return candidate;
    }
    return;
  };
  const applyRuleSet = (rules) => {
    appliedRules = rules.slice();
    reconcile();
  };
  const applyDraft = () => applyRuleSet(draftRules);
  const applyCommitted = () => applyRuleSet(committedRules);
  const setDraft = (next) => {
    editRevision += 1;
    draftRules = next;
    unsaved = !sameRules(draftRules, committedRules);
    if (!unsaved)
      errorMessage = undefined;
    applyDraft();
    notify(true);
  };
  const loadCommittedRules = async (current) => {
    const settings = context.settings;
    if (!settings) {
      baselineReady = false;
      errorMessage = "settings-unavailable";
      return false;
    }
    const readRevision = settingsRevision;
    let raw;
    try {
      raw = await settings.get(CHAT_CONTROLS_RULES_KEY);
    } catch {
      if (destroyed || current !== generation || readRevision !== settingsRevision)
        return baselineReady;
      baselineReady = false;
      errorMessage = "settings-load-failed";
      return false;
    }
    if (destroyed || current !== generation || readRevision !== settingsRevision)
      return baselineReady;
    committedRules = [...normalizeChatControlRules(raw).rules];
    baselineReady = true;
    if (!unsaved) {
      draftRules = committedRules.slice();
      committedRevision = editRevision;
      errorMessage = undefined;
    }
    return true;
  };
  const subscribeSettings = () => {
    const settings = context.settings;
    if (!settings || typeof settings.watch !== "function")
      return;
    try {
      settingsUnsubscribe = settings.watch(CHAT_CONTROLS_RULES_KEY, (value) => {
        if (destroyed || saving || editRevision !== committedRevision)
          return;
        settingsRevision += 1;
        committedRules = [...normalizeChatControlRules(value).rules];
        baselineReady = true;
        draftRules = committedRules.slice();
        committedRevision = editRevision;
        errorMessage = undefined;
        applyDraft();
        notify(true);
      });
    } catch {
      settingsUnsubscribe = undefined;
    }
  };
  const performSave = async (requested, revisionAtQueue) => {
    if (destroyed)
      return false;
    const settings = context.settings;
    if (!settings) {
      errorMessage = "settings-unavailable";
      applyCommitted();
      notify(true);
      return false;
    }
    if (!baselineReady) {
      errorMessage = "settings-load-failed";
      applyCommitted();
      notify(true);
      return false;
    }
    const current = ++writeGeneration;
    saving = true;
    notify(true);
    let ok = false;
    try {
      if (destroyed)
        return false;
      await settings.set(CHAT_CONTROLS_RULES_KEY, toChatControlRulesPayload(requested));
      if (destroyed || current !== writeGeneration)
        return false;
      committedRules = requested.slice();
      committedRevision = revisionAtQueue;
      settingsRevision += 1;
      unsaved = !sameRules(draftRules, committedRules);
      errorMessage = undefined;
      applyDraft();
      ok = true;
    } catch {
      if (destroyed || current !== writeGeneration)
        return false;
      errorMessage = "save-failed";
      applyCommitted();
    } finally {
      if (current === writeGeneration) {
        saving = false;
        notify(true);
      }
    }
    return ok;
  };
  const save = () => {
    if (destroyed)
      return Promise.resolve(false);
    const requested = draftRules.slice();
    const revisionAtQueue = editRevision;
    const run = saveChain.then(() => performSave(requested, revisionAtQueue));
    saveChain = run.then(() => {
      return;
    }, () => {
      return;
    });
    return run;
  };
  const addRule = (rule) => {
    const normalized = normalizeChatControlRule(rule);
    if (!normalized)
      return false;
    if (draftRules.some((existing) => existing.id === normalized.id))
      return false;
    if (draftRules.some((existing) => chatControlTargetSignature(existing.target) === chatControlTargetSignature(normalized.target)))
      return false;
    setDraft([...draftRules, normalized]);
    return true;
  };
  const setRuleEnabled = (id, enabled) => {
    if (typeof id !== "string" || typeof enabled !== "boolean")
      return;
    const index = draftRules.findIndex((rule) => rule.id === id);
    if (index < 0)
      return;
    const next = draftRules.slice();
    next[index] = { ...next[index], enabled };
    setDraft(next);
  };
  const deleteRule = (id) => {
    if (typeof id !== "string" || !draftRules.some((rule) => rule.id === id))
      return;
    setDraft(draftRules.filter((rule) => rule.id !== id));
  };
  const showAll = () => {
    if (draftRules.every((rule) => !rule.enabled))
      return;
    setDraft(draftRules.map((rule) => rule.enabled ? { ...rule, enabled: false } : rule));
  };
  const deleteAll = () => {
    if (draftRules.length === 0)
      return;
    setDraft([]);
  };
  const setArmed = (value) => {
    if (typeof value !== "boolean" || value === armed)
      return;
    armed = value;
    notify(true);
  };
  const enable = (ui, current) => {
    active = true;
    try {
      for (const [mount, suffix] of MOUNTS) {
        const accept = (root, callbackContext, lifetime) => {
          if (!active || destroyed || generation !== current || !validAnchor(root, callbackContext, mount, suffix) || !isHTMLElement(callbackContext.node))
            return;
          const anchor = { root, context: callbackContext, mount, suffix, lifetime };
          anchors.set(callbackContext.node, anchor);
          reconcile();
          return anchor;
        };
        const registration = ui.registerDomDecorator({
          mount,
          render(root, callbackContext) {
            const lifetime = { root, disposed: false };
            const previous = lifetimes.get(root);
            if (previous)
              previous.disposed = true;
            lifetimes.set(root, lifetime);
            if (retireLifetimeAnchors(previous))
              reconcile();
            accept(root, callbackContext, lifetime);
            return () => {
              if (lifetime.disposed)
                return;
              lifetime.disposed = true;
              if (lifetimes.get(root) !== lifetime)
                return;
              lifetimes.delete(root);
              if (retireLifetimeAnchors(lifetime))
                reconcile();
            };
          },
          update(root, callbackContext) {
            if (typeof callbackContext !== "object" || callbackContext === null || !isHTMLElement(callbackContext.node) || !active || destroyed || generation !== current)
              return;
            const existing = anchors.get(callbackContext.node);
            if (existing && existing.root !== root)
              return;
            if (!validAnchor(root, callbackContext, mount, suffix))
              return;
            let lifetime = lifetimes.get(root);
            if (!lifetime || lifetime.disposed) {
              lifetime = { root, disposed: false };
              lifetimes.set(root, lifetime);
            }
            if (existing) {
              existing.context = callbackContext;
              existing.lifetime = lifetime;
            } else
              anchors.set(callbackContext.node, { root, context: callbackContext, mount, suffix, lifetime });
            reconcile();
          }
        });
        if (typeof registration !== "function")
          throw new Error("Unsupported decorator registration");
        if (destroyed || current !== generation) {
          registration();
          throw new Error("Stale decorator registration");
        }
        disposers.push(() => registration());
      }
      disposers.push(context.styles.add(COMPACT_CSS, { scope: "global" }));
      return true;
    } catch {
      disable();
      return false;
    }
  };
  const refresh = async () => {
    const current = ++generation;
    disable();
    try {
      const granted = await context.host.permissions.getGranted();
      if (destroyed || current !== generation || !Array.isArray(granted) || !granted.every((permission) => typeof permission === "string") || !granted.includes("app_manipulation"))
        return false;
      const ui = context.host.ui;
      if (!hasDecoratorUI(ui) || !enable(ui, current))
        return false;
      await loadCommittedRules(current);
      if (destroyed || current !== generation)
        return false;
      available = baselineReady;
      applyDraft();
      notify(true);
      return true;
    } catch {
      return false;
    }
  };
  return {
    start() {
      if (destroyed)
        return Promise.resolve(false);
      if (started)
        return started;
      try {
        const subscription = context.host.events.on("SPINDLE_PERMISSION_CHANGED", () => {
          refresh();
        });
        if (typeof subscription !== "function")
          throw new Error("Unsupported permission subscription");
        unsubscribe = () => subscription();
        subscribeSettings();
        started = refresh();
      } catch {
        ++generation;
        disable();
        started = Promise.resolve(false);
      }
      return started;
    },
    destroy() {
      if (destroyed)
        return;
      destroyed = true;
      ++generation;
      ++writeGeneration;
      disable();
      unsubscribe?.();
      unsubscribe = undefined;
      settingsUnsubscribe?.();
      settingsUnsubscribe = undefined;
      subscribers.clear();
    },
    getState: () => snapshot(),
    subscribe(listener) {
      if (typeof listener !== "function")
        return () => {
          return;
        };
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    addRule,
    setRuleEnabled,
    deleteRule,
    showAll,
    deleteAll,
    save,
    retry: save,
    setArmed,
    getPickerAnchors,
    getPickerRoot,
    listPickerCandidates,
    describeControlPath
  };
}

// src/modules/chat_controls/picker.ts
var PICKER_CSS = `
[data-control-picker] { font: 14px/1.5 var(--lumiverse-suite-font-family, var(--lumiverse-font-family, sans-serif)); color: var(--lumiverse-suite-text, var(--lumiverse-text, #eeeaf5)); }
[data-control-picker] *, [data-control-picker] *::before { box-sizing: border-box; }
[data-control-picker] [hidden] { display: none !important; }
[data-control-picker] [data-picker-panel] { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; width: min(360px, calc(100vw - 32px)); max-height: 70vh; overflow: auto; padding: 18px; border: 1px solid var(--lumiverse-suite-border, var(--lumiverse-border, #494052)); border-radius: var(--lumiverse-suite-radius, 8px); background: var(--lumiverse-suite-surface-elevated, var(--lumiverse-bg-elevated, #231e30)); box-shadow: var(--lumiverse-suite-shadow, 0 8px 30px #0006); pointer-events: auto; }
[data-control-picker] h2 { font: inherit; font-size: 18px; font-weight: 650; margin: 0 0 8px; }
[data-control-picker] p { margin: 0 0 12px; overflow-wrap: anywhere; }
[data-control-picker] [data-picker-status] { color: var(--lumiverse-suite-text-muted, var(--lumiverse-text-muted, #b9b2c7)); }
[data-control-picker] ul { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 6px; }
[data-control-picker] button { font: inherit; color: inherit; cursor: pointer; min-height: 38px; border: 1px solid var(--lumiverse-suite-border, var(--lumiverse-border, #494052)); border-radius: var(--lumiverse-suite-radius, 8px); padding: 7px 10px; background: var(--lumiverse-suite-surface, var(--lumiverse-bg, #1c1826)); }
[data-control-picker] li button { width: 100%; text-align: left; overflow-wrap: anywhere; }
[data-control-picker] button:hover { background: var(--lumiverse-suite-surface-hover, var(--lumiverse-bg-hover, #2d283a)); }
[data-control-picker] button:focus-visible { outline: 2px solid var(--lumiverse-suite-accent, var(--lumiverse-primary, #9370db)); outline-offset: 2px; }
[data-control-picker] [data-picker-confirm] { margin-inline-end: 8px; }
[data-control-picker] [data-picker-highlight] { position: fixed; pointer-events: none; z-index: 2147483646; border: 2px solid var(--lumiverse-suite-accent, var(--lumiverse-primary, #9370db)); border-radius: 6px; box-shadow: 0 0 0 3px var(--lumiverse-suite-surface, #1c1826); }
[data-control-picker] [data-picker-probe] { position: fixed; left: 0; top: 0; width: 100px; height: 100px; pointer-events: none; visibility: hidden; }
`;
function createControlPicker(options) {
  const doc = options.overlayRoot.ownerDocument;
  const win = doc.defaultView;
  let destroyed = false;
  let cleanupSession;
  let cleanupSuppression;
  return {
    start() {
      if (destroyed || !win || !options.overlayRoot.isConnected)
        return false;
      cleanupSession?.();
      cleanupSuppression?.();
      let anchors;
      let candidates;
      try {
        anchors = [...new Set(options.getAnchors())].filter((anchor) => anchor.isConnected && anchor.ownerDocument === doc);
        candidates = options.listCandidates();
      } catch {
        return false;
      }
      const previous = doc.activeElement;
      const surface = doc.createElement("div");
      surface.setAttribute("data-control-picker", "");
      const style = doc.createElement("style");
      style.textContent = PICKER_CSS;
      const panel = doc.createElement("section");
      panel.setAttribute("data-picker-panel", "");
      panel.setAttribute("aria-label", "Choose a chat control");
      const title = doc.createElement("h2");
      title.textContent = "Choose a chat control";
      const help = doc.createElement("p");
      help.textContent = "Choose a supported control in the chat, or use Tab and Enter on the list below. Escape cancels.";
      const status = doc.createElement("p");
      status.setAttribute("data-picker-status", "");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.setAttribute("aria-atomic", "true");
      const list = doc.createElement("ul");
      list.setAttribute("aria-label", "Supported chat controls");
      const cancel = doc.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      const confirm = doc.createElement("button");
      confirm.type = "button";
      confirm.textContent = "Hide matching controls";
      confirm.setAttribute("data-picker-confirm", "");
      confirm.hidden = true;
      const highlight = doc.createElement("div");
      highlight.setAttribute("data-picker-highlight", "");
      highlight.setAttribute("aria-hidden", "true");
      highlight.hidden = true;
      const probe = doc.createElement("div");
      probe.setAttribute("data-picker-probe", "");
      probe.setAttribute("aria-hidden", "true");
      panel.append(title, help, status, list, confirm, cancel);
      surface.append(panel, highlight, probe);
      options.overlayRoot.append(style, surface);
      let active = true;
      let pending;
      let highlighted;
      const releases = [];
      const listen = (target, name, listener, capture = false) => {
        target.addEventListener(name, listener, capture);
        releases.push(() => target.removeEventListener(name, listener, capture));
      };
      const admitted = (candidate) => !!candidate && candidate.element.isConnected && candidate.element.ownerDocument === doc && Number.isSafeInteger(candidate.matches) && candidate.matches > 0 && anchors.some((anchor) => anchor.contains(candidate.element));
      const describe = (path) => {
        try {
          const candidate = options.describeControl(path);
          return admitted(candidate) ? candidate : undefined;
        } catch {
          return;
        }
      };
      const measureHighlight = () => {
        highlight.hidden = true;
        if (!highlighted || !admitted(highlighted))
          return;
        for (let ancestor = options.overlayRoot;ancestor; ancestor = ancestor.parentElement) {
          const computed = win.getComputedStyle(ancestor);
          if (computed.perspective && computed.perspective !== "none")
            return;
          const transform = computed.transform;
          if (transform && transform !== "none") {
            const matrix = /^matrix\(([^)]+)\)$/.exec(transform)?.[1].split(",").map(Number);
            if (!matrix || matrix.length !== 6 || !matrix.every(Number.isFinite) || matrix[1] !== 0 || matrix[2] !== 0 || matrix[0] <= 0 || matrix[3] <= 0)
              return;
          }
          if (computed.rotate && computed.rotate !== "none" && computed.rotate !== "0deg")
            return;
        }
        const rects = highlighted.element.getClientRects();
        const rect = rects.length === 1 ? rects[0] : undefined;
        const calibration = probe.getClientRects()[0];
        if (!rect || !calibration || ![rect.left, rect.top, rect.width, rect.height, calibration.left, calibration.top, calibration.width, calibration.height].every(Number.isFinite) || rect.width <= 0 || rect.height <= 0 || calibration.width <= 0 || calibration.height <= 0)
          return;
        const scaleX = calibration.width / 100;
        const scaleY = calibration.height / 100;
        highlight.style.left = `${(rect.left - calibration.left) / scaleX}px`;
        highlight.style.top = `${(rect.top - calibration.top) / scaleY}px`;
        highlight.style.width = `${rect.width / scaleX}px`;
        highlight.style.height = `${rect.height / scaleY}px`;
        highlight.hidden = false;
      };
      const showHighlight = (candidate) => {
        highlighted = candidate;
        measureHighlight();
      };
      const restoreFocus = () => {
        if (options.returnFocus)
          options.returnFocus();
        else if (previous instanceof win.HTMLElement && previous.isConnected)
          previous.focus();
      };
      const cleanup = () => {
        if (!active)
          return;
        const hadFocus = surface.contains(doc.activeElement);
        active = false;
        for (const release of releases.splice(0).reverse())
          release();
        surface.remove();
        style.remove();
        pending = undefined;
        highlighted = undefined;
        if (cleanupSession === cleanup)
          cleanupSession = undefined;
        if (hadFocus && previous instanceof win.HTMLElement && previous.isConnected)
          previous.focus();
      };
      cleanupSession = cleanup;
      const finish = (candidate) => {
        if (!active)
          return;
        cleanup();
        restoreFocus();
        if (candidate)
          options.onPick(candidate);
        else
          options.onCancel();
      };
      const resetConfirmation = (message) => {
        pending = undefined;
        list.hidden = false;
        confirm.hidden = true;
        status.textContent = message;
        list.firstElementChild?.firstElementChild instanceof win.HTMLElement ? list.firstElementChild.firstElementChild.focus() : cancel.focus();
      };
      const choose = (candidate) => {
        if (!active || pending)
          return;
        const current = describe([candidate.element]);
        if (!current) {
          status.textContent = "That control is no longer available. Choose another supported control.";
          return;
        }
        if (current.matches > 1) {
          pending = current;
          list.hidden = true;
          confirm.hidden = false;
          status.textContent = `${current.matches} matching controls. Hiding “${current.label}” applies to matching controls in all chats for this account, not only this chat. Confirm to add this rule.`;
          showHighlight(current);
          cancel.focus();
        } else
          finish(current);
      };
      const swallow = (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      const suppressNextClick = (candidate) => {
        cleanupSuppression?.();
        const targets = anchors.filter((anchor) => anchor.contains(candidate.element));
        const listener = (event) => {
          if (!event.composedPath().includes(candidate.element))
            return;
          swallow(event);
          release();
        };
        const release = () => {
          win.clearTimeout(timer);
          for (const target of targets)
            target.removeEventListener("click", listener, true);
          if (cleanupSuppression === release)
            cleanupSuppression = undefined;
        };
        for (const target of targets)
          target.addEventListener("click", listener, true);
        const timer = win.setTimeout(release, 800);
        cleanupSuppression = release;
      };
      const capture = (event) => {
        const target = event.target;
        if (!active || target instanceof win.Node && surface.contains(target))
          return;
        const path = event.composedPath().filter((entry) => entry !== undefined);
        const candidate = describe(path);
        if (!candidate) {
          if (event.type !== "pointerover")
            status.textContent = "That control is not supported. Choose a control from the list, or Cancel.";
          showHighlight(undefined);
          return;
        }
        if (event.type === "pointerover") {
          if (!pending)
            showHighlight(candidate);
          return;
        }
        swallow(event);
        if (event.type === "pointerdown")
          suppressNextClick(candidate);
        choose(candidate);
      };
      const keydown = (event) => {
        if (event instanceof win.KeyboardEvent && event.key === "Escape") {
          swallow(event);
          finish();
        }
      };
      for (const anchor of anchors) {
        listen(anchor, "pointerdown", capture, true);
        listen(anchor, "click", capture, true);
        listen(anchor, "pointerover", capture, true);
      }
      listen(win, "keydown", keydown, true);
      listen(win, "scroll", measureHighlight, true);
      listen(win, "resize", measureHighlight);
      listen(cancel, "click", () => finish());
      listen(confirm, "click", () => {
        if (!pending)
          return;
        const current = describe([pending.element]);
        if (!current) {
          resetConfirmation("That control is no longer available. Choose another supported control.");
          return;
        }
        if (current.matches !== pending.matches || current.label !== pending.label || current.target.ownerIdentifier !== pending.target.ownerIdentifier || current.target.mount !== pending.target.mount || current.target.kind !== pending.target.kind || current.target.semanticAttribute !== pending.target.semanticAttribute || current.target.semanticValue !== pending.target.semanticValue) {
          pending = current;
          status.textContent = `${current.matches} matching controls now. This rule applies in all chats for this account. Confirm again to continue.`;
          cancel.focus();
          return;
        }
        finish(current);
      });
      for (const candidate of candidates) {
        if (!admitted(candidate))
          continue;
        const item = doc.createElement("li");
        const button = doc.createElement("button");
        button.type = "button";
        button.textContent = candidate.label;
        listen(button, "click", () => choose(candidate));
        listen(button, "focus", () => showHighlight(describe([candidate.element])));
        item.append(button);
        list.append(item);
      }
      status.textContent = list.children.length ? "The list also lets you choose controls that are disabled in the chat." : "No supported controls are available in the current chat. Cancel and try again when they appear.";
      const first = list.firstElementChild?.firstElementChild;
      if (first instanceof win.HTMLElement)
        first.focus();
      else
        cancel.focus();
      return true;
    },
    destroy() {
      if (destroyed)
        return;
      destroyed = true;
      cleanupSession?.();
      cleanupSuppression?.();
    }
  };
}

// src/modules/chat_controls/view.ts
var VIEW_CSS = `
[data-chat-controls-settings] {
  color: var(--lumiverse-suite-text, var(--lumiverse-text, #eeeaf5));
  font-family: var(--lumiverse-suite-font-family, var(--lumiverse-font-family, sans-serif));
  font-size: 14px; line-height: 1.5; max-width: 760px; margin-inline: auto;
  padding: clamp(12px, 3vw, 24px); display: grid; gap: 20px;
  --lcs-view-muted: var(--lumiverse-suite-text-muted, var(--lumiverse-text-muted, #b9b2c7));
  --lcs-view-border: var(--lumiverse-suite-border, var(--lumiverse-border, #494052));
  --lcs-view-accent: var(--lumiverse-suite-accent, var(--lumiverse-primary, #9370db));
}
[data-chat-controls-settings] *, [data-chat-controls-settings] *::before { box-sizing: border-box; }
[data-chat-controls-settings] [hidden] { display: none !important; }
[data-chat-controls-settings] h2 { font: inherit; font-size: 22px; line-height: 1.25; font-weight: 650; letter-spacing: -.025em; margin: 0 0 8px; }
[data-chat-controls-settings] p { margin: 0; }
[data-chat-controls-settings] .lcs-view-muted { color: var(--lcs-view-muted); }
[data-chat-controls-settings] .lcs-view-pick { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
[data-chat-controls-settings] .lcs-view-pick p { flex: 1 1 240px; }
[data-chat-controls-settings] button {
  appearance: none; font: inherit; font-weight: 600; color: inherit; cursor: pointer;
  border: 1px solid var(--lcs-view-border); border-radius: var(--lumiverse-suite-radius, 8px);
  background: var(--lumiverse-suite-surface-elevated, var(--lumiverse-bg-elevated, #231e30));
  min-height: 38px; padding: 7px 12px; text-align: center;
  transition: background var(--lumiverse-suite-transition, 160ms ease);
}
[data-chat-controls-settings] button:not(:disabled):hover { background: var(--lumiverse-suite-surface-hover, var(--lumiverse-bg-hover, #2d283a)); }
[data-chat-controls-settings] button.lcs-view-primary { background: var(--lcs-view-accent); color: var(--lumiverse-text-on-primary, #fff); border-color: transparent; }
[data-chat-controls-settings] button.lcs-view-primary:not(:disabled):hover { background: var(--lumiverse-suite-accent-hover, var(--lumiverse-primary-hover, #a784ef)); }
[data-chat-controls-settings] button.lcs-view-danger { color: var(--lumiverse-danger, #f6a6ae); }
[data-chat-controls-settings] button:disabled { opacity: .55; cursor: not-allowed; }
[data-chat-controls-settings] :is(button, input):focus-visible { outline: 2px solid var(--lcs-view-accent); outline-offset: 3px; }
[data-chat-controls-settings] .lcs-view-feedback { border-inline-start: 3px solid var(--lcs-view-accent); padding-inline-start: 12px; display: grid; gap: 8px; }
[data-chat-controls-settings] .lcs-view-feedback button { justify-self: start; }
[data-chat-controls-settings] ul { list-style: none; padding: 0; margin: 0; border: 1px solid var(--lcs-view-border); border-radius: var(--lumiverse-suite-radius, 8px); overflow: hidden; }
[data-chat-controls-settings] li { display: flex; align-items: center; gap: 12px; padding: 12px; background: var(--lumiverse-suite-surface, var(--lumiverse-bg, #1c1826)); }
[data-chat-controls-settings] li + li { border-top: 1px solid var(--lcs-view-border); }
[data-chat-controls-settings] label { display: flex; align-items: center; gap: 12px; flex: 1; min-width: 0; cursor: pointer; }
[data-chat-controls-settings] input { accent-color: var(--lcs-view-accent); width: 18px; height: 18px; flex: 0 0 18px; margin: 0; }
[data-chat-controls-settings] .lcs-view-rule-copy { min-width: 0; display: grid; gap: 3px; }
[data-chat-controls-settings] .lcs-view-rule-label { font-weight: 600; overflow-wrap: anywhere; }
[data-chat-controls-settings] .lcs-view-rule-status { font-size: 12px; color: var(--lcs-view-muted); }
[data-chat-controls-settings] .lcs-view-empty { padding: 24px 16px; border: 1px dashed var(--lcs-view-border); border-radius: var(--lumiverse-suite-radius, 8px); text-align: center; }
[data-chat-controls-settings] .lcs-view-actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
[data-chat-controls-settings] .lcs-view-actions p { flex: 1 1 220px; font-size: 12px; }
[data-chat-controls-settings] .lcs-view-confirm { padding: 16px; display: grid; gap: 10px; border: 1px solid var(--lumiverse-danger, #f6a6ae); border-radius: var(--lumiverse-suite-radius, 8px); }
[data-chat-controls-settings] .lcs-view-limits { font-size: 12px; border-top: 1px solid var(--lcs-view-border); padding-top: 14px; }
@media (max-width: 420px) {
  [data-chat-controls-settings] li { gap: 8px; padding: 10px; }
  [data-chat-controls-settings] .lcs-view-pick button { width: 100%; }
}
@media (prefers-reduced-motion: reduce) { [data-chat-controls-settings] button { transition: none; } }
`;
var viewSequence = 0;
function renderChatControlsSettings(root, callbacks) {
  const doc = root.ownerDocument;
  const prefix = `lcs-controls-${++viewSequence}`;
  const make = (tag, text, className) => {
    const element = doc.createElement(tag);
    if (text !== undefined)
      element.textContent = text;
    if (className)
      element.className = className;
    return element;
  };
  const setText = (element, text) => {
    if (element.textContent !== text)
      element.textContent = text;
  };
  const button = (text, action, className) => {
    const element = make("button", text, className);
    element.type = "button";
    element.dataset.action = action;
    return element;
  };
  const surface = make("section");
  surface.setAttribute("data-chat-controls-settings", "");
  surface.setAttribute("aria-labelledby", `${prefix}-title`);
  surface.tabIndex = -1;
  const style = make("style", VIEW_CSS);
  const header = make("header");
  const title = make("h2", "Hidden Controls");
  title.id = `${prefix}-title`;
  header.append(title, make("p", "Choose chat controls to hide. Your saved rules apply wherever a matching supported control appears.", "lcs-view-muted"));
  const pickRow = make("div", undefined, "lcs-view-pick");
  const pick = button("Pick control", "pick", "lcs-view-primary");
  pick.disabled = true;
  const instruction = make("p", "Pick a control from the chat, not from this list.", "lcs-view-muted");
  instruction.id = `${prefix}-pick-help`;
  instruction.setAttribute("aria-live", "polite");
  instruction.setAttribute("aria-atomic", "true");
  pick.setAttribute("aria-describedby", instruction.id);
  pickRow.append(pick, instruction);
  const feedback = make("div", undefined, "lcs-view-feedback");
  const live = make("p");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  live.setAttribute("aria-atomic", "true");
  const retry = button("Retry", "retry");
  retry.hidden = true;
  retry.disabled = true;
  feedback.hidden = true;
  feedback.append(live, retry);
  const rulesRegion = make("div");
  const list = make("ul");
  list.hidden = true;
  list.setAttribute("aria-label", "Hidden control rules");
  const empty = make("div", undefined, "lcs-view-empty");
  empty.append(make("p", "No hidden controls yet"), make("p", "Pick a supported control to add a rule.", "lcs-view-muted"));
  rulesRegion.append(list, empty);
  const actions = make("div", undefined, "lcs-view-actions");
  const showAll = button("Show all", "show-all");
  const deleteAll = button("Delete all", "delete-all", "lcs-view-danger");
  showAll.disabled = true;
  deleteAll.disabled = true;
  actions.append(showAll, deleteAll, make("p", "Show all turns rules off but keeps them. Delete all removes the rules.", "lcs-view-muted"));
  const confirmation = make("div", undefined, "lcs-view-confirm");
  confirmation.setAttribute("role", "group");
  confirmation.setAttribute("aria-labelledby", `${prefix}-confirm-title`);
  const confirmTitle = make("strong", "Delete all saved rules?");
  confirmTitle.id = `${prefix}-confirm-title`;
  const confirmActions = make("div", undefined, "lcs-view-actions");
  const cancel = button("Cancel", "cancel");
  const confirmDelete = button("Confirm delete all", "confirm-delete", "lcs-view-danger");
  confirmActions.append(cancel, confirmDelete);
  confirmation.append(confirmTitle, make("p", "All rules in this list will be removed. Matching chat controls will be shown."), confirmActions);
  const limits = make("p", "Only supported chat controls can be picked. Some panels and closed shadow controls are not supported. If an extension renames a control, you may need to pick it again.", "lcs-view-muted lcs-view-limits");
  surface.append(header, pickRow, feedback, rulesRegion, actions, limits);
  root.append(style, surface);
  const rows = new Map;
  let state;
  let destroyed = false;
  let confirming = false;
  let rowSequence = 0;
  const editable = () => !!state?.available && !state.saving && !state.armed && !destroyed;
  const restoreFocus = () => {
    if (!deleteAll.disabled)
      deleteAll.focus();
    else if (!pick.disabled)
      pick.focus();
    else
      surface.focus();
  };
  const closeConfirmation = (restore) => {
    const hadFocus = confirmation.contains(doc.activeElement);
    confirming = false;
    confirmation.remove();
    deleteAll.setAttribute("aria-expanded", "false");
    if (restore && hadFocus)
      restoreFocus();
  };
  const onClick = (event) => {
    const target = event.target;
    if (!(target instanceof doc.defaultView.Element))
      return;
    const control = target.closest("button[data-action]");
    if (!control || !surface.contains(control) || control.disabled || destroyed)
      return;
    const action = control.dataset.action;
    if (action === "cancel") {
      closeConfirmation(true);
      return;
    }
    if (!editable())
      return;
    if (action === "pick") {
      pick.disabled = true;
      callbacks.onPick();
    } else if (action === "retry" && state?.unsaved)
      callbacks.onRetry();
    else if (action === "show-all" && state?.rules.some((rule) => rule.enabled))
      callbacks.onShowAll();
    else if (action === "delete-all" && state?.rules.length) {
      if (confirming) {
        cancel.focus();
        return;
      }
      confirming = true;
      actions.after(confirmation);
      deleteAll.setAttribute("aria-expanded", "true");
      cancel.focus();
    } else if (action === "confirm-delete" && confirming) {
      closeConfirmation(true);
      callbacks.onDeleteAll();
    } else if (action === "delete") {
      const id = control.closest("[data-rule-id]")?.dataset.ruleId;
      if (id && rows.has(id))
        callbacks.onDelete(id);
    }
  };
  const onChange = (event) => {
    const target = event.target;
    if (!(target instanceof doc.defaultView.HTMLInputElement) || target.disabled || !editable())
      return;
    const id = target.closest("[data-rule-id]")?.dataset.ruleId;
    if (id && rows.get(id)?.input === target)
      callbacks.onRuleEnabled(id, target.checked);
  };
  const onKeydown = (event) => {
    if (event.key !== "Escape" || !confirming)
      return;
    event.preventDefault();
    event.stopPropagation();
    closeConfirmation(true);
  };
  deleteAll.setAttribute("aria-expanded", "false");
  confirmation.id = `${prefix}-confirmation`;
  deleteAll.setAttribute("aria-controls", confirmation.id);
  surface.addEventListener("click", onClick);
  surface.addEventListener("change", onChange);
  surface.addEventListener("keydown", onKeydown);
  return {
    update(next) {
      if (destroyed)
        return;
      state = next;
      const focused = doc.activeElement;
      const focusedRow = [...rows.values()].find((row) => row.element.contains(focused));
      surface.setAttribute("aria-busy", String(next.saving));
      const locked = !editable();
      pick.disabled = locked;
      showAll.disabled = locked || !next.rules.some((rule) => rule.enabled);
      deleteAll.disabled = locked || next.rules.length === 0;
      retry.hidden = !next.unsaved;
      retry.disabled = locked || !next.unsaved;
      setText(instruction, !next.available ? "Hidden Controls is unavailable. It needs app manipulation permission and supported host controls." : next.armed ? "Close Settings, then choose a supported chat control" : "Pick a control from the chat, not from this list.");
      const draftNotice = next.saveFailed ? "Changes in this list are not saved. Chat visibility was restored to the last saved rules." : "Changes in this list are not saved yet. Chat visibility may preview these changes; statuses describe what is currently applied.";
      setText(live, next.saving ? `Saving changes… ${draftNotice}` : next.unsaved ? `${next.saveFailed ? "Could not save changes. " : ""}${next.error ? `${next.error} ` : ""}${draftNotice} Retry to save this draft.` : next.error ? next.error : "Rules are saved automatically when you change them.");
      feedback.hidden = !next.saving && !next.unsaved && !next.error;
      if (confirming && (locked || next.rules.length === 0))
        closeConfirmation(true);
      const wanted = new Set(next.rules.map((rule) => rule.id));
      for (const [id, row] of rows) {
        if (!wanted.has(id)) {
          row.element.remove();
          rows.delete(id);
        }
      }
      next.rules.forEach((rule, index) => {
        let row = rows.get(rule.id);
        if (!row) {
          const element = make("li");
          element.dataset.ruleId = rule.id;
          const label = make("label");
          const input = make("input");
          input.type = "checkbox";
          const copy = make("span", undefined, "lcs-view-rule-copy");
          const name = make("span", undefined, "lcs-view-rule-label");
          const status = make("span", undefined, "lcs-view-rule-status");
          status.id = `${prefix}-status-${++rowSequence}`;
          status.setAttribute("aria-live", "polite");
          status.setAttribute("aria-atomic", "true");
          input.setAttribute("aria-describedby", status.id);
          const remove = button("Delete", "delete");
          copy.append(name, status);
          label.append(input, copy);
          element.append(label, remove);
          row = { element, input, label: name, status, remove };
          rows.set(rule.id, row);
        }
        setText(row.label, rule.label);
        row.input.checked = rule.enabled;
        row.input.disabled = locked;
        row.input.setAttribute("aria-label", `Enable hiding: ${rule.label}`);
        row.remove.disabled = locked;
        row.remove.setAttribute("aria-label", `Delete rule: ${rule.label}`);
        const status = next.statuses[rule.id];
        setText(row.status, status === "hidden" ? "Hidden" : status === "paused" ? "Paused" : status === "not-found" ? "Not found" : "Not saved yet");
        const current = list.children[index];
        if (current !== row.element)
          list.insertBefore(row.element, current ?? null);
      });
      list.hidden = next.rules.length === 0;
      empty.hidden = next.rules.length !== 0;
      if (focused && surface.contains(focused) && doc.activeElement !== focused) {
        if (focused instanceof doc.defaultView.HTMLElement)
          focused.focus();
      } else if (focusedRow && !surface.contains(focused)) {
        const nextInput = [...rows.values()].find((row) => !row.input.disabled)?.input;
        if (nextInput)
          nextInput.focus();
        else if (!pick.disabled)
          pick.focus();
        else
          surface.focus();
      }
    },
    destroy() {
      if (destroyed)
        return;
      destroyed = true;
      surface.removeEventListener("click", onClick);
      surface.removeEventListener("change", onChange);
      surface.removeEventListener("keydown", onKeydown);
      closeConfirmation(false);
      rows.clear();
      surface.remove();
      style.remove();
      state = undefined;
    }
  };
}

// src/modules/chat_controls/index.ts
function canActivate(value) {
  return typeof value === "object" && value !== null && "activate" in value && typeof value.activate === "function";
}
function createChatControlsModule() {
  let runtime;
  let disposeUI;
  let generation = 0;
  return {
    id: "chat_controls",
    async start(context) {
      ++generation;
      disposeUI?.();
      disposeUI = undefined;
      runtime?.destroy();
      if (!context)
        return;
      const current = generation;
      const controller = createChatControlsRuntime(context);
      runtime = controller;
      const ui = context.host.ui;
      let tab;
      let view;
      let picker;
      let pickerRoot;
      let pickerAnchors = [];
      let unsubscribeSettings;
      let picking = false;
      let settingsOpen = true;
      let returning = false;
      let uiError;
      let returnUnavailable = false;
      let active = true;
      let unsubscribeState;
      const windowForUI = () => tab?.root.ownerDocument.defaultView;
      const canUse = () => !!context.settings && !!tab && canActivate(tab) && !!unsubscribeSettings && !!controller.getPickerRoot() && controller.getState().available && !returnUnavailable;
      const refreshView = () => {
        const state = controller.getState();
        if (state.armed && !controller.getPickerRoot())
          controller.setArmed(false);
        if (!state.available) {
          picker?.destroy();
          picker = undefined;
          picking = false;
        }
        const currentAnchors = controller.getPickerAnchors();
        if (picking && (controller.getPickerRoot() !== pickerRoot || currentAnchors.length !== pickerAnchors.length || currentAnchors.some((anchor, index) => anchor !== pickerAnchors[index]))) {
          picker?.destroy();
          picker = undefined;
          picking = false;
          controller.setArmed(false);
        }
        view?.update({
          ...controller.getState(),
          armed: controller.getState().armed || picking,
          available: canUse(),
          saveFailed: state.error === "save-failed",
          error: state.error === "save-failed" ? "Try again to save the changes in this list." : uiError || (state.error === "settings-unavailable" ? "Settings storage is unavailable." : state.error)
        });
      };
      const returnToTab = () => {
        picking = false;
        controller.setArmed(false);
        if (!active || !tab || !canActivate(tab))
          return;
        returning = true;
        try {
          tab.activate();
        } catch {
          returnUnavailable = true;
          uiError = "Hidden Controls is unavailable: Settings could not be reopened.";
        } finally {
          returning = false;
        }
        refreshView();
        tab.root.querySelector('[data-action="pick"]')?.focus();
      };
      const saveEdit = (edit) => {
        if (!canUse() || controller.getState().saving || picking || controller.getState().armed)
          return;
        uiError = undefined;
        edit();
        controller.save();
      };
      const escapeArmed = (event) => {
        if (!active || picking || !controller.getState().armed || event.key !== "Escape")
          return;
        event.preventDefault();
        event.stopImmediatePropagation();
        controller.setArmed(false);
        tab?.root.querySelector('[data-action="pick"]')?.focus();
      };
      const onSettingsChange = (state) => {
        if (!active || generation !== current || typeof state?.open !== "boolean")
          return;
        settingsOpen = state.open;
        if (returning)
          return;
        if (state.open && picking) {
          picker?.destroy();
          picker = undefined;
          picking = false;
          controller.setArmed(false);
          refreshView();
          return;
        }
        if (state.open || !controller.getState().armed || picking || !canUse())
          return;
        const overlayRoot = controller.getPickerRoot();
        if (!overlayRoot)
          return;
        picker?.destroy();
        pickerRoot = overlayRoot;
        pickerAnchors = controller.getPickerAnchors();
        picking = true;
        controller.setArmed(false);
        picker = createControlPicker({
          overlayRoot,
          getAnchors: controller.getPickerAnchors,
          describeControl: controller.describeControlPath,
          listCandidates: controller.listPickerCandidates,
          returnFocus: () => {
            return;
          },
          onPick(candidate) {
            if (!active || generation !== current || !controller.getState().available)
              return;
            const added = controller.addRule({ id: context.host.uuid.v4(), enabled: true, label: candidate.label, target: candidate.target });
            if (added) {
              uiError = undefined;
              controller.save();
            } else
              uiError = "This control already has a rule, or is no longer supported.";
            returnToTab();
          },
          onCancel: returnToTab
        });
        if (!picker.start()) {
          picking = false;
          uiError = "The control picker is unavailable. Try again from a supported chat.";
          returnToTab();
        }
        refreshView();
      };
      disposeUI = () => {
        if (!active)
          return;
        active = false;
        unsubscribeSettings?.();
        unsubscribeState?.();
        windowForUI()?.removeEventListener("keydown", escapeArmed, true);
        picker?.destroy();
        picker = undefined;
        view?.destroy();
        tab?.destroy();
      };
      try {
        if (typeof ui?.events?.onSettingsChange === "function") {
          const subscription = ui.events.onSettingsChange(onSettingsChange);
          if (typeof subscription === "function")
            unsubscribeSettings = () => subscription();
        }
      } catch {
        uiError = "Hidden Controls is unavailable: Settings events are not supported.";
      }
      unsubscribeState = controller.subscribe(refreshView);
      await controller.start();
      if (!active || generation !== current)
        return;
      try {
        if (typeof ui?.registerSettingsTab !== "function")
          return;
        tab = ui.registerSettingsTab({ id: "hidden-controls", title: "Hidden Controls" });
        if (!tab?.root || typeof tab.destroy !== "function")
          return;
        view = renderChatControlsSettings(tab.root, {
          onPick() {
            if (!canUse() || !settingsOpen || picking || controller.getState().saving)
              return;
            uiError = undefined;
            picker?.destroy();
            picker = undefined;
            controller.setArmed(true);
          },
          onRuleEnabled: (id, enabled) => saveEdit(() => controller.setRuleEnabled(id, enabled)),
          onDelete: (id) => saveEdit(() => controller.deleteRule(id)),
          onShowAll: () => saveEdit(controller.showAll),
          onDeleteAll: () => saveEdit(controller.deleteAll),
          onRetry: () => {
            if (canUse()) {
              uiError = undefined;
              controller.retry();
            }
          }
        });
        windowForUI()?.addEventListener("keydown", escapeArmed, true);
        if (!canActivate(tab))
          uiError = "Hidden Controls is unavailable: this host cannot return to its Settings tab.";
        refreshView();
      } catch {
        disposeUI?.();
      }
    },
    stop() {
      ++generation;
      disposeUI?.();
      disposeUI = undefined;
      runtime?.destroy();
      runtime = undefined;
    }
  };
}

// src/modules/connections_picker/types.ts
var CONNECTIONS_PICKER_VARIANTS = ["A", "B", "C"];

// src/modules/connections_picker/settings-model.ts
var CONNECTIONS_PICKER_SETTINGS_VERSION = 1;
var CONNECTIONS_PICKER_SETTINGS_KEY = buildSettingPath("connections_picker", "connectionsPickerSettings");
var DEFAULT_RECTS = {
  A: { x: 24, y: 24, width: 520, height: 420 },
  B: { x: 80, y: 64, width: 860, height: 560 },
  C: { x: 64, y: 48, width: 1120, height: 680 }
};
var DEFAULTS3 = {
  version: CONNECTIONS_PICKER_SETTINGS_VERSION,
  enabled: true,
  variant: "A",
  variantRects: DEFAULT_RECTS,
  opacity: 1,
  density: "balanced",
  showFavorites: true,
  showRecents: true,
  showSearch: true,
  showTags: true,
  showModels: true,
  launcherEnabled: true,
  favoriteProfileIds: [],
  favoriteModelIds: {},
  recentProfileIds: [],
  tags: [],
  visibleTagIds: [],
  profileTagIds: {},
  migration: { legacyRectMigrated: false }
};
function record3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finite3(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function rect(value) {
  if (!record3(value) || !finite3(value.x) || !finite3(value.y) || !finite3(value.width) || !finite3(value.height))
    return;
  if (value.width <= 0 || value.height <= 0)
    return;
  return { x: value.x, y: value.y, width: value.width, height: value.height };
}
function clone(settings) {
  return {
    ...settings,
    variantRects: {
      A: { ...settings.variantRects.A },
      B: { ...settings.variantRects.B },
      C: { ...settings.variantRects.C }
    },
    migration: { ...settings.migration },
    favoriteProfileIds: [...settings.favoriteProfileIds],
    favoriteModelIds: Object.fromEntries(Object.entries(settings.favoriteModelIds).map(([id, models]) => [id, [...models]])),
    recentProfileIds: [...settings.recentProfileIds],
    tags: settings.tags.map((tag) => ({ ...tag })),
    visibleTagIds: [...settings.visibleTagIds],
    profileTagIds: Object.fromEntries(Object.entries(settings.profileTagIds).map(([id, tags]) => [id, [...tags]]))
  };
}
function defaultConnectionsPickerSettings() {
  return clone(DEFAULTS3);
}
function normalizeConnectionsPickerSettings(value) {
  const out = defaultConnectionsPickerSettings();
  if (!record3(value))
    return out;
  if (typeof value.enabled === "boolean")
    out.enabled = value.enabled;
  if (CONNECTIONS_PICKER_VARIANTS.includes(value.variant))
    out.variant = value.variant;
  else if (value.variant === "provider-tags")
    out.variant = "A";
  else if (value.variant === "split")
    out.variant = "B";
  else if (value.variant === "full")
    out.variant = "C";
  if (finite3(value.opacity))
    out.opacity = Math.min(1, Math.max(0.3, value.opacity));
  if (value.density === "compact" || value.density === "balanced" || value.density === "spacious")
    out.density = value.density;
  for (const key of ["showFavorites", "showRecents", "showSearch", "showTags", "showModels", "launcherEnabled"]) {
    if (typeof value[key] === "boolean")
      out[key] = value[key];
  }
  if (typeof value.showRecent === "boolean")
    out.showRecents = value.showRecent;
  if (typeof value.showModelMetadata === "boolean")
    out.showModels = value.showModelMetadata;
  const stringIds = (candidate, limit = Number.MAX_SAFE_INTEGER) => Array.isArray(candidate) ? [...new Set(candidate.filter((item) => typeof item === "string" && item.trim().length > 0))].slice(0, limit) : [];
  const idMap = (candidate) => record3(candidate) ? Object.fromEntries(Object.entries(candidate).map(([id, ids]) => [id, stringIds(ids)]).filter(([, ids]) => ids.length > 0)) : {};
  out.favoriteProfileIds = stringIds(value.favoriteProfileIds);
  out.favoriteModelIds = idMap(value.favoriteModelIds);
  out.recentProfileIds = stringIds(value.recentProfileIds, 8);
  out.visibleTagIds = stringIds(value.visibleTagIds);
  out.profileTagIds = idMap(value.profileTagIds);
  const tags = Array.isArray(value.tags) ? value.tags : value.profileTags;
  if (Array.isArray(tags)) {
    const seen = new Set;
    out.tags = tags.flatMap((candidate, index) => {
      if (!record3(candidate) || typeof candidate.id !== "string" || !candidate.id.trim() || seen.has(candidate.id))
        return [];
      if (typeof candidate.name !== "string" || !candidate.name.trim() || typeof candidate.color !== "string")
        return [];
      seen.add(candidate.id);
      return [{ id: candidate.id, name: candidate.name.trim(), color: candidate.color, order: finite3(candidate.order) ? candidate.order : index }];
    }).sort((left, right) => left.order - right.order || left.name.localeCompare(right.name));
  }
  if (record3(value.variantRects)) {
    for (const variant of CONNECTIONS_PICKER_VARIANTS) {
      const persisted = rect(value.variantRects[variant]);
      if (persisted)
        out.variantRects[variant] = persisted;
    }
  }
  const migration = record3(value.migration) && value.migration.legacyRectMigrated === true;
  const legacyRect = rect(value.rect);
  if (!migration && legacyRect) {
    out.variantRects[out.variant] = legacyRect;
    out.migration.legacyRectMigrated = true;
  } else if (migration) {
    out.migration.legacyRectMigrated = true;
  }
  return out;
}

// src/modules/connections_picker/index.ts
function createConnectionsPickerModule() {
  return createProductivityHostSurfaceModule({
    id: "connections_picker",
    surfaceId: "connections_picker.panel",
    settingsKey: CONNECTIONS_PICKER_SETTINGS_KEY,
    coreSettingsKey: "connectionsPickerSettings",
    normalize: normalizeConnectionsPickerSettings,
    enabled: (settings) => settings.enabled,
    mountPoint: () => "chat_actions",
    quickToolbarAction: {
      id: "lumiverse_suite.connections_picker.open",
      label: "Connections Picker",
      subtitle: "Choose the active connection and model",
      iconName: "waypoints"
    }
  });
}

// src/shared/permissions.ts
class PermissionBroker {
  ctx;
  decisions = new Map;
  pending = new Map;
  constructor(ctx) {
    this.ctx = ctx;
  }
  async ensure(permission, reason) {
    const cached = this.decisions.get(permission);
    if (cached !== undefined)
      return cached;
    const pending = this.pending.get(permission);
    if (pending)
      return pending;
    const request = (async () => {
      try {
        const granted = await this.ctx.permissions.request([permission], { reason });
        const allowed = granted.includes(permission);
        this.decisions.set(permission, allowed);
        return allowed;
      } finally {
        this.pending.delete(permission);
      }
    })();
    this.pending.set(permission, request);
    return request;
  }
  async run(permission, reason, action) {
    if (!await this.ensure(permission, reason))
      return;
    return action();
  }
}

// src/modules/character_library_scope/types.ts
var CHARACTER_LIBRARY_SCOPE_MODULE_ID = "character_library_scope";
var CHARACTER_LIBRARY_SCOPE_SETTINGS_KEY = buildSettingPath("character_library_scope", "characterLibraryScopeSettings");
var DEFAULT_CHARACTER_LIBRARY_SCOPE_SETTINGS = Object.freeze({
  enabled: false,
  scope: "mine",
  showBadge: true,
  showFacet: true
});
function defaultCharacterLibraryScopeSettings() {
  return { ...DEFAULT_CHARACTER_LIBRARY_SCOPE_SETTINGS };
}
function isCharacterLibraryScope(value) {
  return value === "mine" || value === "shared";
}
function normalizeCharacterLibraryScopeSettings(value) {
  const normalized = { ...DEFAULT_CHARACTER_LIBRARY_SCOPE_SETTINGS };
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return normalized;
  const source = value;
  if (typeof source.enabled === "boolean")
    normalized.enabled = source.enabled;
  if (isCharacterLibraryScope(source.scope))
    normalized.scope = source.scope;
  if (typeof source.showBadge === "boolean")
    normalized.showBadge = source.showBadge;
  if (typeof source.showFacet === "boolean")
    normalized.showFacet = source.showFacet;
  return normalized;
}

// src/modules/character_library_scope/index.ts
var MODULE_ID = CHARACTER_LIBRARY_SCOPE_MODULE_ID;
var SETTINGS_KEY = CHARACTER_LIBRARY_SCOPE_SETTINGS_KEY;
var CHARACTER_EDITOR_TAB_ID = "character_library_scope";
var LIBRARY_SCOPE_EXTENSION_KEY = "_lumiverse_library_scope";
var DEFAULT_SETTINGS = defaultCharacterLibraryScopeSettings();
var MODULE_STYLES = String.raw`
[data-lumiverse-module="character_library_scope"]{box-sizing:border-box;color:var(--lumiverse-text,inherit);font:inherit}
[data-lumiverse-module="character_library_scope"] [data-lumiverse-scope-header]{align-items:center;display:flex;flex-wrap:wrap;gap:8px;margin:0 0 10px}
[data-lumiverse-module="character_library_scope"] [data-lumiverse-scope-title]{font-weight:600;margin-inline-end:auto}
[data-lumiverse-module="character_library_scope"] [data-lumiverse-scope-badge]{background:var(--lumiverse-surface-raised,#252332);border:1px solid var(--lumiverse-border-subtle,#5b5870);border-radius:999px;font-size:.8em;padding:2px 8px}
[data-lumiverse-module="character_library_scope"] [data-lumiverse-scope-facet]{font:inherit;min-height:30px}
`;
function isRecord3(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function method(candidate, name) {
  const value = candidate?.[name];
  return typeof value === "function" ? value.bind(candidate) : undefined;
}
function scopeValue(value, fallback) {
  return value === "mine" || value === "shared" ? value : fallback;
}
function stringValue(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
function sameSettings(left, right) {
  return left.enabled === right.enabled && left.scope === right.scope && left.showBadge === right.showBadge && left.showFacet === right.showFacet;
}
function sameStoredSettings(value, expected) {
  try {
    return JSON.stringify(value) === JSON.stringify(expected);
  } catch {
    return false;
  }
}
function extensionUuid(context) {
  return readExtensionInstallationId(context.host);
}
function uiRecord(context) {
  const ui = context.host.ui;
  return isRecord3(ui) ? ui : undefined;
}
function elementLike(value) {
  if (!value || typeof value !== "object")
    return false;
  const candidate = value;
  return typeof candidate.append === "function" && typeof candidate.remove === "function" && typeof candidate.replaceChildren === "function";
}
function markOwned(node, installedUuid) {
  node.setAttribute("data-lumiverse-module", MODULE_ID);
  if (!installedUuid)
    return;
  node.setAttribute("data-spindle-extension-root", installedUuid);
  node.setAttribute("data-spindle-ext", installedUuid);
  node.setAttribute("data-lumiverse-installed-uuid", installedUuid);
}
function createCharacterLibraryScopeModule() {
  let running = false;
  let starting = false;
  let context;
  let settingsApi;
  let current = { ...DEFAULT_SETTINGS };
  let stopSettingsWatch;
  let lifecycleGeneration = 0;
  let activeRoot;
  let activeTab;
  let activeDisposers = [];
  let stylesActive = false;
  let editorSessionKey = "";
  let editorSessionGeneration = 0;
  let scopeWriteGeneration = 0;
  const emitMetadata = (extra = {}) => {
    const payload = {
      scope: extra.scope ?? current.scope,
      showBadge: extra.showBadge ?? current.showBadge,
      showFacet: extra.showFacet ?? current.showFacet,
      ...extra.characterId === undefined ? {} : { characterId: extra.characterId },
      ...extra.characterName === undefined ? {} : { characterName: extra.characterName },
      ...extra.count === undefined ? {} : { count: extra.count }
    };
    context?.bus?.emit("library-scope/metadata", payload);
  };
  const emitChanged = (characterId, scope, previousScope) => {
    const payload = { characterId, scope, previousScope };
    context?.bus?.emit("library-scope/changed", payload);
  };
  const clearResources = () => {
    lifecycleGeneration += 1;
    scopeWriteGeneration += 1;
    editorSessionKey = "";
    editorSessionGeneration += 1;
    for (const dispose of activeDisposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {}
    }
    try {
      method(activeTab, "destroy")?.();
    } catch {}
    activeTab = undefined;
    try {
      activeRoot?.remove();
    } catch {}
    activeRoot = undefined;
    if (stylesActive) {
      context?.styles.clear();
      stylesActive = false;
    }
  };
  const persistSettings = (nextValue) => {
    current = normalizeCharacterLibraryScopeSettings(nextValue);
    settingsApi?.set(SETTINGS_KEY, current).catch(() => {
      return;
    });
    if (!running)
      return;
    clearResources();
    if (current.enabled)
      activate();
  };
  const renderSettings = (root, disposers, activationContext) => {
    root.replaceChildren();
    const doc = root.ownerDocument;
    const section = doc.createElement("section");
    markOwned(section, extensionUuid(activationContext));
    const heading = doc.createElement("h3");
    heading.textContent = "Character library scope";
    section.append(heading);
    const scopeLabel = doc.createElement("label");
    scopeLabel.textContent = "Default library";
    const scopeSelect = doc.createElement("select");
    scopeSelect.dataset.lumiverseScopeFacet = "settings";
    for (const scope of ["mine", "shared"]) {
      const option = doc.createElement("option");
      option.value = scope;
      option.textContent = scope === "shared" ? "Shared" : "Mine";
      option.selected = current.scope === scope;
      scopeSelect.append(option);
    }
    const onScope = () => {
      const nextScope = scopeValue(scopeSelect.value, current.scope);
      if (nextScope !== current.scope)
        persistSettings({ ...current, scope: nextScope });
    };
    scopeSelect.addEventListener("change", onScope);
    disposers.push(() => scopeSelect.removeEventListener("change", onScope));
    scopeLabel.append(scopeSelect);
    section.append(scopeLabel);
    for (const [key, labelText] of [["showBadge", "Show scope badge"], ["showFacet", "Show scope facet"]]) {
      const label = doc.createElement("label");
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = current[key];
      const onChange = () => persistSettings({ ...current, [key]: checkbox.checked });
      checkbox.addEventListener("change", onChange);
      disposers.push(() => checkbox.removeEventListener("change", onChange));
      label.append(checkbox, doc.createTextNode(labelText));
      section.append(label);
    }
    root.append(section);
    disposers.push(() => section.remove());
  };
  const activate = () => {
    if (!context || !running || !current.enabled || activeRoot)
      return;
    const activationContext = context;
    const activationGeneration = lifecycleGeneration;
    const isCurrent = () => running && current.enabled && context === activationContext && lifecycleGeneration === activationGeneration;
    const ui = uiRecord(activationContext);
    const registerCharacterEditorTab = method(ui, "registerCharacterEditorTab");
    const editor = isRecord3(ui?.characterEditor) ? ui.characterEditor : undefined;
    const getState = method(editor, "getState");
    const onChange = method(editor, "onChange");
    const updateExtensions = method(editor, "updateExtensions");
    if (!registerCharacterEditorTab || !editor || !getState || !onChange || !updateExtensions)
      return;
    let tabValue;
    try {
      tabValue = registerCharacterEditorTab({ id: CHARACTER_EDITOR_TAB_ID, title: "Library scope" });
    } catch {
      return;
    }
    if (!isRecord3(tabValue))
      return;
    const tabRoot = tabValue.root;
    if (!elementLike(tabRoot)) {
      try {
        method(tabValue, "destroy")?.();
      } catch {}
      return;
    }
    const root = tabRoot;
    activeRoot = root;
    activeTab = tabValue;
    markOwned(root, extensionUuid(activationContext));
    root.dataset.lumiverseScopeRoot = "true";
    activationContext.styles.add(MODULE_STYLES, { scope: "root" });
    stylesActive = true;
    const disposers = [];
    activeDisposers = disposers;
    const readEditorState = () => {
      try {
        const value = getState();
        return isRecord3(value) ? value : undefined;
      } catch {
        return;
      }
    };
    const syncEditorSession = (state) => {
      const characterId = stringValue(state?.characterId);
      const key = state?.open === true && characterId ? characterId : "";
      if (key !== editorSessionKey) {
        editorSessionKey = key;
        editorSessionGeneration += 1;
      }
      return key;
    };
    let renderEditor = () => {
      return;
    };
    const persistScope = async (characterId, scope, previousScope, expectedSessionGeneration, expectedWriteGeneration) => {
      if (!isCurrent())
        return;
      const editorState = readEditorState();
      if (editorState?.open !== true || stringValue(editorState.characterId) !== characterId)
        return;
      if (editorSessionGeneration !== expectedSessionGeneration || editorSessionKey !== characterId)
        return;
      let granted = false;
      try {
        granted = await new PermissionBroker(activationContext.host).ensure("characters", `change character ${characterId} to the ${scope} library`);
      } catch {
        renderEditor(editorSessionGeneration === expectedSessionGeneration && editorSessionKey === characterId ? editorState : undefined);
        return;
      }
      if (!granted || !isCurrent() || editorSessionGeneration !== expectedSessionGeneration || editorSessionKey !== characterId || scopeWriteGeneration !== expectedWriteGeneration) {
        renderEditor(editorSessionGeneration === expectedSessionGeneration && editorSessionKey === characterId ? editorState : undefined);
        return;
      }
      try {
        updateExtensions((extensionsValue) => {
          const extensions = isRecord3(extensionsValue) ? extensionsValue : {};
          return { ...extensions, [LIBRARY_SCOPE_EXTENSION_KEY]: scope };
        }, { immediate: true });
        const flush = method(editor, "flush");
        if (flush)
          await flush();
      } catch {
        renderEditor();
        return;
      }
      if (!isCurrent() || editorSessionGeneration !== expectedSessionGeneration || editorSessionKey !== characterId || scopeWriteGeneration !== expectedWriteGeneration) {
        renderEditor();
        return;
      }
      emitChanged(characterId, scope, previousScope);
      emitMetadata({ characterId, scope });
      renderEditor();
    };
    renderEditor = (stateValue) => {
      root.replaceChildren();
      const editorState = isRecord3(stateValue) ? stateValue : readEditorState();
      const characterId = syncEditorSession(editorState);
      if (editorState?.open !== true || !characterId)
        return;
      const extensions = isRecord3(editorState.extensions) ? editorState.extensions : {};
      const scope = scopeValue(extensions[LIBRARY_SCOPE_EXTENSION_KEY], current.scope);
      root.dataset.lumiverseLibraryScope = scope;
      const section = root.ownerDocument.createElement("section");
      markOwned(section, extensionUuid(activationContext));
      const header = root.ownerDocument.createElement("header");
      markOwned(header, extensionUuid(activationContext));
      header.dataset.lumiverseScopeHeader = "true";
      const title = root.ownerDocument.createElement("span");
      title.dataset.lumiverseScopeTitle = "true";
      title.textContent = "Character library scope";
      header.append(title);
      if (current.showBadge) {
        const badge = root.ownerDocument.createElement("span");
        badge.dataset.lumiverseScopeBadge = "true";
        badge.textContent = scope === "shared" ? "Shared" : "Mine";
        badge.setAttribute("aria-label", `Library scope: ${scope}`);
        header.append(badge);
      }
      if (current.showFacet) {
        const scopeLabel = root.ownerDocument.createElement("label");
        scopeLabel.textContent = "Library scope";
        const scopeSelect = root.ownerDocument.createElement("select");
        scopeSelect.dataset.lumiverseScopeFacet = "character-editor";
        scopeSelect.setAttribute("aria-label", "Character library scope");
        for (const optionScope of ["mine", "shared"]) {
          const option = root.ownerDocument.createElement("option");
          option.value = optionScope;
          option.textContent = optionScope === "shared" ? "Shared" : "Mine";
          option.selected = optionScope === scope;
          scopeSelect.append(option);
        }
        const expectedSessionGeneration = editorSessionGeneration;
        const onScope = () => {
          if (!isCurrent())
            return;
          const nextScope = scopeValue(scopeSelect.value, scope);
          if (nextScope === scope)
            return;
          scopeSelect.disabled = true;
          const expectedWriteGeneration = ++scopeWriteGeneration;
          persistScope(characterId, nextScope, scope, expectedSessionGeneration, expectedWriteGeneration);
        };
        scopeSelect.addEventListener("change", onScope);
        disposers.push(() => scopeSelect.removeEventListener("change", onScope));
        scopeLabel.append(scopeSelect);
        header.append(scopeLabel);
      }
      section.append(header);
      root.append(section);
    };
    try {
      const unsubscribe = onChange((stateValue) => {
        if (isCurrent())
          renderEditor(stateValue);
      });
      if (typeof unsubscribe === "function")
        disposers.push(unsubscribe);
    } catch {}
    renderEditor();
    emitMetadata();
  };
  const applySettings = (nextValue) => {
    const next = normalizeCharacterLibraryScopeSettings(nextValue);
    if (sameSettings(current, next))
      return;
    current = next;
    if (!running)
      return;
    clearResources();
    if (current.enabled)
      activate();
  };
  return {
    id: MODULE_ID,
    async start(moduleContext) {
      if (running || starting)
        return;
      starting = true;
      const startGeneration = ++lifecycleGeneration;
      context = moduleContext;
      settingsApi = requireSuiteSettings(moduleContext ?? {});
      const saved = await settingsApi.get(SETTINGS_KEY);
      if (startGeneration !== lifecycleGeneration || context !== moduleContext) {
        starting = false;
        return;
      }
      current = normalizeCharacterLibraryScopeSettings(saved);
      if (!sameStoredSettings(saved, current)) {
        await settingsApi.set(SETTINGS_KEY, current);
        if (startGeneration !== lifecycleGeneration || context !== moduleContext) {
          starting = false;
          return;
        }
      }
      running = true;
      starting = false;
      stopSettingsWatch = settingsApi.watch(SETTINGS_KEY, (value) => {
        if (running)
          applySettings(value);
      });
      if (current.enabled)
        activate();
    },
    stop() {
      if (!running && !starting) {
        clearResources();
        stopSettingsWatch?.();
        stopSettingsWatch = undefined;
        context = undefined;
        settingsApi = undefined;
        return;
      }
      running = false;
      starting = false;
      lifecycleGeneration += 1;
      stopSettingsWatch?.();
      stopSettingsWatch = undefined;
      clearResources();
      context = undefined;
      settingsApi = undefined;
    }
  };
}

// src/modules/character_display/types.ts
var CHARACTER_DISPLAY_MODULE_ID = "character_display";
var CHARACTER_DISPLAY_SETTINGS_KEY = buildSettingPath(CHARACTER_DISPLAY_MODULE_ID, "characterDisplaySettings");
var CHARACTER_DISPLAY_ENABLED_KEY = buildSettingPath(CHARACTER_DISPLAY_MODULE_ID, "enabled");
var CHARACTER_DISPLAY_HOMEPAGE_SETTINGS_KEY = buildSettingPath(CHARACTER_DISPLAY_MODULE_ID, "homepageSettings");
var CHARACTER_DISPLAY_TAB_SETTINGS_KEY = buildSettingPath(CHARACTER_DISPLAY_MODULE_ID, "characterTabSettings");

// src/modules/character_display/settings-model.ts
var DEFAULT_VISIBLE_METADATA = Object.freeze(["creator", "tags"]);
var CHARACTER_DISPLAY_DEFAULTS = Object.freeze({
  enabled: true,
  useHomepageSettings: true,
  thumbnailWidth: 170,
  thumbnailHeight: 226,
  density: "compact",
  footerMode: "balanced",
  visibleMetadata: DEFAULT_VISIBLE_METADATA,
  tagRows: 1,
  viewMode: "grid",
  defaultSort: "recent",
  defaultFilter: "characters",
  maxVisibleTags: 6
});
var DENSITIES = new Set(["compact", "balanced", "large", "custom"]);
var FOOTER_MODES = new Set(["compact", "balanced", "spacious"]);
var VIEW_MODES = new Set(["grid", "single", "list"]);
var SORT_FIELDS = new Set(["name", "recent", "created", "shuffle"]);
var FILTER_TABS = new Set(["characters", "favorites", "groups"]);
var SORT_DIRECTIONS = new Set(["asc", "desc"]);
function isRecord4(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function clampInteger(value, min, max, fallback) {
  if (!finiteNumber(value))
    return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
function enumValue(value, values, fallback) {
  return typeof value === "string" && values.has(value) ? value : fallback;
}
function copyDefaults() {
  return {
    enabled: CHARACTER_DISPLAY_DEFAULTS.enabled,
    useHomepageSettings: CHARACTER_DISPLAY_DEFAULTS.useHomepageSettings,
    thumbnailWidth: CHARACTER_DISPLAY_DEFAULTS.thumbnailWidth,
    thumbnailHeight: CHARACTER_DISPLAY_DEFAULTS.thumbnailHeight,
    density: CHARACTER_DISPLAY_DEFAULTS.density,
    footerMode: CHARACTER_DISPLAY_DEFAULTS.footerMode,
    visibleMetadata: [...CHARACTER_DISPLAY_DEFAULTS.visibleMetadata],
    tagRows: CHARACTER_DISPLAY_DEFAULTS.tagRows,
    viewMode: CHARACTER_DISPLAY_DEFAULTS.viewMode,
    defaultSort: CHARACTER_DISPLAY_DEFAULTS.defaultSort,
    defaultFilter: CHARACTER_DISPLAY_DEFAULTS.defaultFilter,
    maxVisibleTags: CHARACTER_DISPLAY_DEFAULTS.maxVisibleTags
  };
}
function normalizeVisibleMetadata(value) {
  if (!Array.isArray(value))
    return [...DEFAULT_VISIBLE_METADATA];
  const metadata = [];
  for (const item of value) {
    if ((item === "creator" || item === "tags") && !metadata.includes(item))
      metadata.push(item);
  }
  return value.length > 0 && metadata.length === 0 ? [...DEFAULT_VISIBLE_METADATA] : metadata;
}
function normalizeModelSettings(value) {
  const source = isRecord4(value) ? value : {};
  const settings = copyDefaults();
  if (typeof source.enabled === "boolean")
    settings.enabled = source.enabled;
  if (typeof source.useHomepageSettings === "boolean")
    settings.useHomepageSettings = source.useHomepageSettings;
  settings.thumbnailWidth = clampInteger(source.thumbnailWidth, 96, 360, settings.thumbnailWidth);
  settings.thumbnailHeight = clampInteger(source.thumbnailHeight, 120, 520, settings.thumbnailHeight);
  settings.density = enumValue(source.density, DENSITIES, settings.density);
  settings.footerMode = enumValue(source.footerMode, FOOTER_MODES, settings.footerMode);
  settings.visibleMetadata = normalizeVisibleMetadata(source.visibleMetadata);
  settings.tagRows = clampInteger(source.tagRows, 0, 5, settings.tagRows);
  settings.viewMode = enumValue(source.viewMode, VIEW_MODES, settings.viewMode);
  settings.defaultSort = enumValue(source.defaultSort, SORT_FIELDS, settings.defaultSort);
  settings.defaultFilter = enumValue(source.defaultFilter, FILTER_TABS, settings.defaultFilter);
  settings.maxVisibleTags = clampInteger(source.maxVisibleTags, 1, 20, settings.maxVisibleTags);
  return settings;
}
function defaultCharacterDisplaySettings() {
  return copyDefaults();
}
function normalizeCharacterDisplaySettings(value) {
  return normalizeModelSettings(value);
}
function normalizeSurface(value) {
  return value === "characters-tab" ? "characters-tab" : "homepage";
}
function normalizeQuery(value, display) {
  const source = isRecord4(value) ? value : {};
  const filterTab = enumValue(source.filterTab, FILTER_TABS, display.defaultFilter);
  let sortField = enumValue(source.sortField, SORT_FIELDS, display.defaultSort);
  if (filterTab === "groups" && sortField === "shuffle")
    sortField = "recent";
  return {
    filterTab,
    sortField,
    sortDirection: enumValue(source.sortDirection, SORT_DIRECTIONS, "desc"),
    viewMode: enumValue(source.viewMode, VIEW_MODES, display.viewMode)
  };
}
function resolveCharacterDisplaySettings(input) {
  const homepageSettings = normalizeModelSettings(input?.homepageSettings);
  const characterTabSettings = normalizeModelSettings(input?.characterTabSettings);
  const surface = normalizeSurface(input?.surface);
  const display = surface === "characters-tab" && !characterTabSettings.useHomepageSettings ? characterTabSettings : homepageSettings;
  return {
    display: { ...display, visibleMetadata: [...display.visibleMetadata] },
    query: normalizeQuery(input?.currentBrowserState, display)
  };
}
function getCharacterGridMetrics(settings) {
  const display = normalizeModelSettings(settings);
  const footerHeight = display.footerMode === "compact" ? 52 : display.footerMode === "spacious" ? 92 : 72;
  const gap = display.density === "compact" ? 10 : display.density === "large" ? 18 : 14;
  return {
    cardMinWidth: display.thumbnailWidth,
    imageHeight: display.thumbnailHeight,
    footerHeight,
    gap,
    rowHeight: display.thumbnailHeight + footerHeight + gap
  };
}
var HOMEPAGE_OWNERSHIP_LABELS = new Set(["mine", "my character", "my characters"]);
function buildCharacterDisplayCss(settings) {
  const normalized = normalizeModelSettings(settings);
  const metrics = getCharacterGridMetrics(normalized);
  const creatorDisplay = normalized.visibleMetadata.includes("creator") ? "block" : "none";
  const tagsDisplay = normalized.visibleMetadata.includes("tags") ? "flex" : "none";
  return [
    ":root {",
    `  --character-card-min-width: ${metrics.cardMinWidth}px;`,
    `  --character-card-height: ${metrics.imageHeight + metrics.footerHeight}px;`,
    `  --character-card-footer-height: ${metrics.footerHeight}px;`,
    `  --character-card-gap: ${metrics.gap}px;`,
    `  --character-card-tag-rows: ${normalized.tagRows};`,
    `  --character-card-creator-display: ${creatorDisplay};`,
    `  --character-card-tags-display: ${tagsDisplay};`,
    "}"
  ].join(`
`);
}

// src/modules/character_display/host-adapter.ts
var MAX_CHAT_FALLBACK_RESULTS = 100;
var MAX_CHARACTER_RESULTS = 100;
var MAX_WORLD_BOOK_RESULTS = 200;
var MAX_PREVIEW_LENGTH = 280;
var EXTENSION_IDENTIFIER = "lumiverse_suite";
var MODULE_ID2 = "character_display";
var NOOP = () => {
  return;
};
function isRecord5(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function asFunction(value) {
  return typeof value === "function" ? value : undefined;
}
function method2(source, name) {
  if (!isRecord5(source))
    return;
  return asFunction(source[name]);
}
function finite4(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function text(value, maxLength = 4096) {
  if (typeof value !== "string")
    return;
  const result = value.trim();
  if (result.length === 0 || result.length > maxLength)
    return;
  return result;
}
function id(value) {
  return text(value, 256);
}
function valueAt(source, keys) {
  if (!source)
    return;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(source, key))
      return source[key];
  }
  return;
}
function textAt(source, keys, maxLength = 4096) {
  return text(valueAt(source, keys), maxLength);
}
function elementLike2(value) {
  if (!value || typeof value !== "object")
    return false;
  const candidate = value;
  return candidate.nodeType === 1 || typeof candidate.append === "function" || typeof candidate.appendChild === "function" || typeof candidate.setAttribute === "function";
}
function elementFrom(value, depth = 0) {
  if (depth > 3 || value === null || value === undefined)
    return;
  if (elementLike2(value))
    return value;
  if (!isRecord5(value))
    return;
  return elementFrom(value.root ?? value.element ?? value.target, depth + 1);
}
function attribute(element, name) {
  try {
    const result = element.getAttribute?.(name);
    return typeof result === "string" ? result : undefined;
  } catch {
    return;
  }
}
function setAttribute(element, name, value) {
  try {
    element.setAttribute?.(name, value);
  } catch {}
}
function isConnected(element) {
  try {
    return element.isConnected === true;
  } catch {
    return false;
  }
}
function once(action) {
  let active = true;
  return () => {
    if (!active)
      return;
    active = false;
    try {
      action();
    } catch {}
  };
}
function toDispose(value) {
  if (typeof value === "function")
    return once(() => {
      value();
    });
  if (!isRecord5(value))
    return NOOP;
  const destroy = method2(value, "destroy");
  if (destroy)
    return once(() => {
      destroy.call(value);
    });
  const dispose = method2(value, "dispose");
  if (dispose)
    return once(() => {
      dispose.call(value);
    });
  const unsubscribe = method2(value, "unsubscribe");
  if (unsubscribe)
    return once(() => {
      unsubscribe.call(value);
    });
  const unmount = method2(value, "unmount");
  if (unmount)
    return once(() => {
      unmount.call(value);
    });
  return NOOP;
}
function normalizeActive(value) {
  const root = isRecord5(value) && isRecord5(value.active) ? value.active : value;
  const record = isRecord5(root) ? root : undefined;
  const character = isRecord5(record?.character) ? record.character : undefined;
  const characterId = id(value) ?? id(valueAt(record, ["characterId", "character_id", "activeCharacterId", "active_character_id"])) ?? id(valueAt(character, ["id", "characterId", "character_id"]));
  const scope = valueAt(record, ["scope", "libraryScope", "library_scope"]);
  const surface = valueAt(record, ["surface", "displaySurface", "display_surface"]);
  const characterName = textAt(record, ["characterName", "character_name", "name"], 4096) ?? textAt(character, ["name"], 4096);
  return {
    characterId: characterId ?? null,
    ...scope === "mine" || scope === "shared" ? { scope } : {},
    ...surface === "homepage" || surface === "characters-tab" ? { surface } : {},
    ...characterName ? { characterName } : {}
  };
}
function unwrapCharacter(value) {
  if (!isRecord5(value))
    return value;
  if (isRecord5(value.character))
    return value.character;
  if (isRecord5(value.data)) {
    if (isRecord5(value.data.character))
      return value.data.character;
    return value.data;
  }
  return value;
}
function chatArray(value) {
  if (Array.isArray(value))
    return value;
  if (!isRecord5(value))
    return [];
  for (const key of ["data", "chats", "items", "results"]) {
    if (Array.isArray(value[key]))
      return value[key];
  }
  if (isRecord5(value.chat))
    return [value.chat];
  return [];
}
function normalizeChat(value) {
  const source = isRecord5(value) ? isRecord5(value.chat) ? value.chat : value : undefined;
  if (!source)
    return null;
  const chatId = id(valueAt(source, ["id", "chatId", "chat_id"]));
  if (!chatId)
    return null;
  const name = textAt(source, ["name", "chatName", "chat_name"], 4096);
  if (!name)
    return null;
  const messageCountValue = finite4(valueAt(source, ["messageCount", "message_count"]));
  const updatedAtValue = finite4(valueAt(source, ["updatedAt", "updated_at"]));
  const createdAtValue = finite4(valueAt(source, ["createdAt", "created_at"]));
  const preview = textAt(source, ["lastMessagePreview", "last_message_preview", "preview"], 4096)?.slice(0, MAX_PREVIEW_LENGTH) ?? "";
  const isGroupValue = valueAt(source, ["isGroup", "is_group", "group"]);
  return {
    id: chatId,
    name,
    messageCount: messageCountValue === undefined ? 0 : Math.max(0, Math.round(messageCountValue)),
    lastMessagePreview: preview.slice(0, MAX_PREVIEW_LENGTH),
    updatedAt: updatedAtValue === undefined ? 0 : Math.max(0, updatedAtValue),
    ...createdAtValue === undefined ? {} : { createdAt: Math.max(0, createdAtValue) },
    ...typeof isGroupValue === "boolean" ? { isGroup: isGroupValue } : {}
  };
}
function normalizeChats(value, limit) {
  const normalized = [];
  const max = limit === undefined ? Number.POSITIVE_INFINITY : Math.max(0, limit);
  for (const item of chatArray(value)) {
    const chat = normalizeChat(item);
    if (!chat)
      continue;
    normalized.push(chat);
    if (normalized.length >= max)
      break;
  }
  return normalized;
}
function responseOkay(response) {
  if (response.ok === false)
    return false;
  const status = finite4(response.status);
  return status === undefined || status >= 200 && status < 300;
}
async function responseJson(response) {
  if (isRecord5(response)) {
    const json = method2(response, "json");
    if (json)
      return json.call(response);
    const textReader = method2(response, "text");
    if (textReader) {
      const body = await textReader.call(response);
      if (typeof body !== "string" || body.trim().length === 0)
        return;
      return JSON.parse(body);
    }
  }
  return response;
}
function throwIfAborted(signal) {
  if (!signal?.aborted)
    return;
  const reason = signal.reason;
  if (reason instanceof Error)
    throw reason;
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  throw error;
}
function cloneJsonSafe(value) {
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined)
      return;
    return JSON.parse(serialized);
  } catch {
    return;
  }
}
function activeChatRecord(value) {
  let candidate = value;
  for (let depth = 0;depth < 4; depth += 1) {
    if (!isRecord5(candidate))
      return;
    const nested = [candidate.activeChat, candidate.active_chat, candidate.active, candidate.chat, candidate.data].find(isRecord5);
    if (!nested)
      return candidate;
    candidate = nested;
  }
  return;
}
function activeChatId(value) {
  const chat = activeChatRecord(value);
  return id(valueAt(chat, ["id", "chatId", "chat_id", "activeChatId", "active_chat_id"]));
}
function activeChatCharacterIds(value) {
  const chat = activeChatRecord(value);
  if (!chat)
    return [];
  const ids = [];
  const seen = new Set;
  const append = (candidate) => {
    const normalized = id(candidate);
    if (!normalized || seen.has(normalized) || ids.length >= MAX_CHARACTER_RESULTS)
      return;
    seen.add(normalized);
    ids.push(normalized);
  };
  append(valueAt(chat, ["character_id", "characterId"]));
  const metadata = valueAt(chat, ["metadata"]);
  if (isRecord5(metadata)) {
    const metadataIds = valueAt(metadata, ["character_ids", "characterIds"]);
    if (Array.isArray(metadataIds)) {
      for (const candidate of metadataIds)
        append(candidate);
    }
  }
  return ids;
}
function worldBookArray(value) {
  let candidate = value;
  for (let depth = 0;depth < 4; depth += 1) {
    if (Array.isArray(candidate))
      return candidate;
    if (!isRecord5(candidate))
      return [];
    const array = ["data", "world_books", "worldBooks", "books", "items", "results"].map((key) => isRecord5(candidate) ? candidate[key] : undefined).find(Array.isArray);
    if (array)
      return array;
    const nested = [candidate.data, candidate.world_books, candidate.worldBooks, candidate.books].find(isRecord5);
    if (!nested)
      return [];
    candidate = nested;
  }
  return [];
}
function normalizeWorldBooks(value) {
  const rows = [];
  const seen = new Set;
  for (const item of worldBookArray(value)) {
    if (!isRecord5(item))
      continue;
    const bookId = id(valueAt(item, ["id", "worldBookId", "world_book_id"]));
    const name = textAt(item, ["name", "title"], 4096);
    if (!bookId || !name || seen.has(bookId))
      continue;
    seen.add(bookId);
    rows.push({ id: bookId, name });
    if (rows.length >= MAX_WORLD_BOOK_RESULTS)
      break;
  }
  return rows;
}
function attachedWorldBookIds(character) {
  const source = unwrapCharacter(character);
  if (!isRecord5(source) || !isRecord5(source.extensions))
    return [];
  const rawIds = valueAt(source.extensions, ["world_book_ids", "worldBookIds"]);
  if (!Array.isArray(rawIds))
    return [];
  const ids = [];
  const seen = new Set;
  for (const rawId of rawIds) {
    const normalized = id(rawId);
    if (!normalized || seen.has(normalized))
      continue;
    seen.add(normalized);
    ids.push(normalized);
    if (ids.length >= MAX_WORLD_BOOK_RESULTS)
      break;
  }
  return ids;
}
function installedExtensionUuid(ctx) {
  const value = id(ctx.host?.extensionInstallationId);
  return value && value.length <= 256 ? value : undefined;
}
function markRoot(root, extensionUuid) {
  const element = elementFrom(root);
  if (!element || !extensionUuid)
    return element;
  const previousRoot = attribute(element, "data-spindle-extension-root");
  const previousExt = attribute(element, "data-spindle-ext");
  if (previousRoot && previousRoot !== extensionUuid || previousExt && previousExt !== extensionUuid) {
    return element;
  }
  setAttribute(element, "data-spindle-extension-root", extensionUuid);
  setAttribute(element, "data-spindle-ext", extensionUuid);
  setAttribute(element, "data-spindle-ext-id", EXTENSION_IDENTIFIER);
  setAttribute(element, "data-lumiverse-module", MODULE_ID2);
  return element;
}
function shouldClaimDetachedRoot(element) {
  if (isConnected(element))
    return false;
  const owner = attribute(element, "data-spindle-extension-root") ?? attribute(element, "data-spindle-ext");
  return !owner;
}
function normalizedSurfaceHandle(value) {
  let raw = value;
  for (let depth = 0;depth < 3 && isRecord5(raw); depth += 1) {
    const nested = raw.handle ?? raw.surface;
    if (nested === undefined || nested === raw)
      break;
    raw = nested;
  }
  if (!isRecord5(raw))
    return;
  const update = method2(raw, "update");
  const destroy = method2(raw, "destroy") ?? method2(raw, "dispose") ?? method2(raw, "unmount");
  const on = method2(raw, "on");
  if (!update && !destroy && !on)
    return;
  let active = true;
  return {
    root: elementFrom(raw),
    update(props) {
      if (!active || !update)
        return;
      update.call(raw, props);
    },
    destroy() {
      if (!active)
        return;
      active = false;
      if (destroy)
        destroy.call(raw);
    },
    on(event, handler) {
      if (!active || !on || typeof event !== "string" || typeof handler !== "function")
        return NOOP;
      let subscription;
      try {
        subscription = on.call(raw, event, handler);
      } catch {
        return NOOP;
      }
      return toDispose(subscription);
    }
  };
}
function readActiveValue(ctx) {
  const directCharacter = method2(ctx, "getActiveCharacter");
  if (directCharacter) {
    try {
      const value = directCharacter.call(ctx);
      if (value !== undefined)
        return value;
    } catch {}
  }
  const activeChat = method2(ctx, "getActiveChat");
  if (activeChat) {
    try {
      const value = activeChat.call(ctx);
      if (value !== undefined)
        return value;
    } catch {}
  }
  const selectors = [
    [ctx.state, "chat.active"],
    [ctx.ui?.events, "chat.active"],
    [ctx.ui?.events, "activeCharacter"]
  ];
  for (const [source, selector] of selectors) {
    const get = method2(source, "get");
    if (!get)
      continue;
    try {
      const value = get.call(source, selector);
      if (value !== undefined)
        return value;
    } catch {}
  }
  return valueAt(isRecord5(ctx) ? ctx : undefined, ["activeCharacterId", "active_character_id"]);
}
function subscribePort(source, methodName, eventName, listener) {
  const subscribe = method2(source, methodName);
  if (!subscribe)
    return;
  try {
    const value = subscribe.call(source, eventName, listener);
    return toDispose(value);
  } catch {
    return;
  }
}
function navigationRegistration(source, listener) {
  if (!isRecord5(source))
    return;
  for (const methodName of ["subscribe", "on", "watch"]) {
    const register = method2(source, methodName);
    if (!register)
      continue;
    try {
      return toDispose(register.call(source, listener));
    } catch {}
  }
  return;
}
function navigationFallback(ctx, reference, params) {
  const ui = ctx.ui;
  const idValue = params.id;
  if (reference.id === "/characters/:id" && idValue) {
    const openCharacter = method2(ui, "openCharacter");
    if (openCharacter)
      return openCharacter.call(ui, idValue);
  }
  if (reference.id === "/chat/:chatId" && idValue) {
    const openChat = method2(ui, "openChat");
    if (openChat)
      return openChat.call(ui, idValue);
  }
  const uiNavigate = method2(ui, "navigate");
  if (uiNavigate)
    return uiNavigate.call(ui, reference.id, params);
  const contextNavigate = method2(ctx.navigation, "navigate");
  if (contextNavigate)
    return contextNavigate.call(ctx.navigation, reference.id, params);
  const directNavigate = method2(ctx, "navigate");
  if (directNavigate)
    return directNavigate.call(ctx, reference.id, params);
  return;
}
function toCharacterDisplayRuntime(ctx) {
  const runtime = ctx;
  return runtime;
}
function createCharacterDisplayHostAdapter(ctx) {
  const runtime = toCharacterDisplayRuntime(ctx);
  const extensionUuid = installedExtensionUuid(runtime);
  let worldBookCache;
  let worldBookSweepPromise;
  const readActiveCharacter = () => normalizeActive(readActiveValue(runtime));
  const subscribeActiveCharacter = (listener) => {
    if (typeof listener !== "function")
      return NOOP;
    let active = true;
    const notify = (value) => {
      if (!active)
        return;
      try {
        listener(normalizeActive(value));
      } catch {}
    };
    const attempts = [
      () => subscribePort(runtime.state, "subscribe", "chat.active", notify),
      () => subscribePort(runtime.ui?.events, "subscribe", "chat.active", notify),
      () => subscribePort(runtime.ui?.events, "on", "chat.active", notify),
      () => subscribePort(runtime.events, "on", "CHAT_SWITCHED", notify),
      () => subscribePort(runtime.events, "on", "CHAT_CHANGED", notify)
    ];
    let selected;
    for (const attempt of attempts) {
      selected = attempt();
      if (selected)
        break;
    }
    if (!selected) {
      active = false;
      return NOOP;
    }
    return once(() => {
      active = false;
      selected?.();
    });
  };
  const getCharacter = async (characterId) => {
    const normalizedId = id(characterId);
    if (!normalizedId)
      return null;
    const characterGetter = method2(runtime.characters, "get");
    const legacyGetter = method2(runtime.character, "get");
    const directGetter = method2(runtime, "getCharacter");
    const getter = characterGetter ?? legacyGetter ?? directGetter;
    const owner = characterGetter ? runtime.characters : legacyGetter ? runtime.character : runtime;
    if (!getter)
      return null;
    try {
      const value = await getter.call(owner, normalizedId);
      const character = unwrapCharacter(value);
      const cloned = cloneJsonSafe(character);
      return isRecord5(cloned) ? cloned : null;
    } catch {
      return null;
    }
  };
  const applyBrowserDefaults = async (_surface, settings, signal) => {
    const cloned = cloneJsonSafe(settings);
    if (!isRecord5(cloned))
      return;
    const filterTab = valueAt(cloned, ["filterTab", "defaultFilter"]);
    const sortField = valueAt(cloned, ["sortField", "defaultSort"]);
    const sortDirection = valueAt(cloned, ["sortDirection"]) ?? "desc";
    const viewMode = valueAt(cloned, ["viewMode"]);
    if ([filterTab, sortField, sortDirection, viewMode].some((value) => value === undefined))
      return;
    throwIfAborted(signal);
    const runtimeFetcher = method2(runtime, "fetch");
    const globalFetcher = asFunction(globalThis.fetch);
    const fetcher = runtimeFetcher ?? globalFetcher;
    if (!fetcher)
      return;
    const owner = runtimeFetcher ? runtime : globalThis;
    const response = await fetcher.call(owner, "/api/v1/settings", {
      method: "PUT",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ filterTab, sortField, sortDirection, viewMode }),
      ...signal ? { signal } : {}
    });
    if (!isRecord5(response) || !responseOkay(response)) {
      throw new Error("Failed to apply character display defaults");
    }
    throwIfAborted(signal);
  };
  const listThisChatCharacters = async (signal) => {
    if (signal?.aborted)
      return [];
    const directGetter = method2(runtime, "getActiveChat");
    const chatGetter = method2(runtime.chats, "getActive");
    const getter = directGetter ?? chatGetter;
    let activeSelector;
    if (getter) {
      const owner = directGetter ? runtime : runtime.chats;
      try {
        activeSelector = await getter.call(owner);
      } catch {
        return [];
      }
    } else {
      activeSelector = readActiveValue(runtime);
    }
    throwIfAborted(signal);
    const chatId = activeChatId(activeSelector);
    if (!chatId)
      return [];
    const runtimeFetcher = method2(runtime, "fetch");
    const globalFetcher = asFunction(globalThis.fetch);
    const fetcher = runtimeFetcher ?? globalFetcher;
    if (!fetcher)
      return [];
    const owner = runtimeFetcher ? runtime : globalThis;
    let activeChat;
    try {
      const response = await fetcher.call(owner, `/api/v1/chats/${encodeURIComponent(chatId)}`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        ...signal ? { signal } : {}
      });
      if (!isRecord5(response) || !responseOkay(response))
        return [];
      activeChat = await responseJson(response);
    } catch (error) {
      if (signal?.aborted || isRecord5(error) && error.name === "AbortError")
        throw error;
      return [];
    }
    throwIfAborted(signal);
    const participantIds = activeChatCharacterIds(activeChat);
    if (participantIds.length === 0)
      return [];
    const characters = [];
    const seen = new Set;
    for (const participantId of participantIds) {
      throwIfAborted(signal);
      const character = await getCharacter(participantId);
      throwIfAborted(signal);
      if (!isRecord5(character))
        continue;
      const cloned = cloneJsonSafe(character);
      if (!isRecord5(cloned))
        continue;
      const characterId = id(valueAt(cloned, ["id", "characterId", "character_id"]));
      if (!characterId || seen.has(characterId))
        continue;
      seen.add(characterId);
      characters.push(cloned);
      if (characters.length >= MAX_CHARACTER_RESULTS)
        break;
    }
    return characters;
  };
  const readWorldBookSweep = async (signal) => {
    if (worldBookCache !== undefined) {
      throwIfAborted(signal);
      return worldBookCache.map((book) => ({ ...book }));
    }
    if (worldBookSweepPromise) {
      const rows = await worldBookSweepPromise;
      throwIfAborted(signal);
      return rows.map((book) => ({ ...book }));
    }
    const hostListAll = method2(runtime.worldBooks, "listAll");
    const hostList = hostListAll ?? method2(runtime.worldBooks, "list");
    const sweep = (async () => {
      throwIfAborted(signal);
      let payload;
      if (hostList) {
        try {
          payload = hostListAll ? await hostList.call(runtime.worldBooks) : await hostList.call(runtime.worldBooks, {
            limit: MAX_WORLD_BOOK_RESULTS,
            offset: 0,
            ...signal ? { signal } : {}
          });
        } catch (error) {
          if (signal?.aborted)
            throw error;
          return [];
        }
      } else {
        const runtimeFetcher = method2(runtime, "fetch");
        const globalFetcher = asFunction(globalThis.fetch);
        const fetcher = runtimeFetcher ?? globalFetcher;
        if (!fetcher)
          return [];
        const owner = runtimeFetcher ? runtime : globalThis;
        try {
          const response = await fetcher.call(owner, `/api/v1/world-books?limit=${MAX_WORLD_BOOK_RESULTS}&offset=0`, {
            method: "GET",
            credentials: "include",
            headers: { Accept: "application/json" },
            ...signal ? { signal } : {}
          });
          if (!isRecord5(response) || !responseOkay(response))
            return [];
          payload = await responseJson(response);
        } catch (error) {
          if (signal?.aborted || isRecord5(error) && error.name === "AbortError")
            throw error;
          return [];
        }
      }
      throwIfAborted(signal);
      const rows = normalizeWorldBooks(payload);
      worldBookCache = rows;
      return rows;
    })();
    worldBookSweepPromise = sweep;
    try {
      const rows = await sweep;
      throwIfAborted(signal);
      return rows.map((book) => ({ ...book }));
    } finally {
      if (worldBookSweepPromise === sweep)
        worldBookSweepPromise = undefined;
    }
  };
  const listAttachedWorldBooks = async (character, signal) => {
    if (signal?.aborted)
      return [];
    const attachedIds = attachedWorldBookIds(character);
    if (attachedIds.length === 0)
      return [];
    const rows = await readWorldBookSweep(signal);
    const attached = new Set(attachedIds);
    return rows.filter((book) => attached.has(book.id)).map((book) => ({ id: book.id, name: book.name }));
  };
  const listChatsForCharacter = async (characterId, signal) => {
    const normalizedId = id(characterId);
    if (!normalizedId || signal?.aborted)
      return [];
    const h10 = method2(runtime.chats, "listForCharacter");
    if (h10) {
      const result = await h10.call(runtime.chats, normalizedId, signal);
      return normalizeChats(result, MAX_CHAT_FALLBACK_RESULTS);
    }
    const runtimeFetcher = method2(runtime, "fetch");
    const globalFetcher = asFunction(globalThis.fetch);
    const fetcher = runtimeFetcher ?? globalFetcher;
    if (!fetcher || signal?.aborted)
      return [];
    const owner = runtimeFetcher ? runtime : globalThis;
    try {
      const response = await fetcher.call(owner, `/api/v1/chats/character-chats/${encodeURIComponent(normalizedId)}`, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" },
        ...signal ? { signal } : {}
      });
      if (!isRecord5(response) || !responseOkay(response))
        return [];
      const payload = await responseJson(response);
      return normalizeChats(payload, MAX_CHAT_FALLBACK_RESULTS);
    } catch (error) {
      if (signal?.aborted || isRecord5(error) && error.name === "AbortError")
        throw error;
      return [];
    }
  };
  const registerSettings = (render) => {
    return NOOP;
  };
  const mountHostSurface = (target, surfaceId, props = {}) => {
    const normalizedSurfaceId = text(surfaceId, 128);
    const mount = method2(runtime.components, "mountHostSurface");
    if (!normalizedSurfaceId || !mount)
      return;
    const element = elementFrom(target);
    if (element && shouldClaimDetachedRoot(element))
      markRoot(element, extensionUuid);
    try {
      const value = mount.call(runtime.components, target, normalizedSurfaceId, isRecord5(props) ? props : {});
      return normalizedSurfaceHandle(value);
    } catch {
      return;
    }
  };
  const navigate = (reference, params = {}) => {
    if (!reference || typeof reference.id !== "string" || reference.id.length === 0)
      return;
    const surfaces = runtime.host?.surfaces;
    const invoke = method2(surfaces, "invoke");
    if (invoke) {
      try {
        return invoke.call(surfaces, reference, isRecord5(params) ? params : {});
      } catch {}
    }
    return navigationFallback(runtime, reference, isRecord5(params) ? params : {});
  };
  const openCharacter = (characterId) => {
    const normalizedId = id(characterId);
    if (!normalizedId)
      return;
    return navigate({ kind: "route", id: "/characters/:id" }, { id: normalizedId });
  };
  const openChat = (chatId) => {
    const normalizedId = id(chatId);
    if (!normalizedId)
      return;
    return navigate({ kind: "route", id: "/chat/:chatId" }, { id: normalizedId });
  };
  const openWorldBook = (bookId) => {
    const normalizedId = id(bookId);
    if (!normalizedId)
      return;
    return navigate({ kind: "modal", id: "world_book_editor" }, { id: normalizedId });
  };
  const editCharacter = (characterId) => {
    const normalizedId = id(characterId);
    if (!normalizedId)
      return;
    const edit = method2(runtime.ui, "editCharacter");
    if (edit)
      return edit.call(runtime.ui, normalizedId);
    return openCharacter(normalizedId);
  };
  const toggleFavorite = (characterId) => {
    const normalizedId = id(characterId);
    if (!normalizedId)
      return;
    const toggle = method2(runtime.ui, "toggleFavorite");
    if (toggle)
      return toggle.call(runtime.ui, normalizedId);
    return;
  };
  const toggleBatch = (characterId, selected) => {
    const normalizedId = id(characterId);
    if (!normalizedId)
      return;
    const toggle = method2(runtime.ui, "toggleBatch");
    if (toggle)
      return toggle.call(runtime.ui, normalizedId, selected === true);
    return;
  };
  const subscribeNavigation = (listener) => {
    if (typeof listener !== "function")
      return NOOP;
    let active = true;
    const notify = (value) => {
      if (!active)
        return;
      try {
        listener(value);
      } catch {}
    };
    const registration = navigationRegistration(runtime.navigation, notify) ?? navigationRegistration(runtime.ui?.navigation, notify) ?? navigationRegistration(runtime.host?.navigation, notify) ?? navigationRegistration(runtime.events, notify) ?? subscribePort(runtime.ui?.events, "on", "navigation", notify);
    if (!registration) {
      active = false;
      return NOOP;
    }
    return once(() => {
      active = false;
      registration();
    });
  };
  const components = runtime.components;
  return {
    components,
    readActiveCharacter,
    getActiveCharacter: readActiveCharacter,
    subscribeActiveCharacter,
    getCharacter,
    applyBrowserDefaults,
    listThisChatCharacters,
    listAttachedWorldBooks,
    listChatsForCharacter,
    registerSettings,
    mountHostSurface,
    markOwnedRoot(root) {
      return markRoot(root, extensionUuid);
    },
    navigate,
    openCharacter,
    openChat,
    openWorldBook,
    editCharacter,
    toggleFavorite,
    toggleBatch,
    subscribeNavigation,
    onNavigation: subscribeNavigation
  };
}

// src/modules/character_display/runtime.ts
function applyCardTargetMetrics(target, settings) {
  const metrics = getCharacterGridMetrics(settings);
  target.style.minWidth = `${metrics.cardMinWidth}px`;
  target.style.height = `${metrics.imageHeight + metrics.footerHeight}px`;
}
var CARD_SURFACE_ID = "character_card";
var GRID_SURFACE_ID = "character_library_grid";
var DENSITY_OPTIONS = [
  ["compact", "Compact"],
  ["balanced", "Balanced"],
  ["large", "Large"],
  ["custom", "Custom"]
];
var FOOTER_OPTIONS = [
  ["compact", "Compact"],
  ["balanced", "Balanced"],
  ["spacious", "Spacious"]
];
var SURFACE_OPTIONS = [
  ["homepage", "Homepage"],
  ["characters-tab", "Characters tab"]
];
var VIEW_OPTIONS = [
  ["grid", "Grid"],
  ["single", "Single"],
  ["list", "List"]
];
var SORT_OPTIONS = [
  ["name", "Name"],
  ["recent", "Recent"],
  ["created", "Created"],
  ["shuffle", "Shuffle"]
];
var FILTER_OPTIONS = [
  ["characters", "Characters"],
  ["favorites", "Favorites"],
  ["groups", "Groups"]
];
var METADATA_OPTIONS = [
  ["creator", "Creator"],
  ["tags", "Tags"]
];
function isRecord6(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function stringValue2(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
function numberValue(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function cloneSettings2(settings) {
  return { ...settings, visibleMetadata: [...settings.visibleMetadata] };
}
function methodOn(value, name) {
  if (!isRecord6(value))
    return;
  const candidate = value[name];
  return typeof candidate === "function" ? { owner: value, fn: candidate } : undefined;
}
function firstMethod(values, name) {
  for (const value of values) {
    const found = methodOn(value, name);
    if (found)
      return found;
  }
  return;
}
function methodResult(values, name, ...args) {
  const found = firstMethod(values, name);
  if (!found)
    return;
  try {
    return found.fn.call(found.owner, ...args);
  } catch {
    return;
  }
}
function selectionId(selection) {
  const id = stringValue2(selection?.characterId);
  return id ?? null;
}
function selectionName(selection) {
  return stringValue2(selection?.characterName);
}
function characterRecord(value) {
  return isRecord6(value) ? value : undefined;
}
function characterName(value, fallback) {
  return stringValue2(characterRecord(value)?.name) ?? fallback;
}
function boundedPreview(value) {
  const text = typeof value === "string" ? value : "";
  return text.slice(0, 280);
}
function chatId(value) {
  return stringValue2(isRecord6(value) ? value.id : undefined);
}
function chatName(value) {
  return stringValue2(isRecord6(value) ? value.name : undefined) ?? "Untitled chat";
}
function chatMessageCount(value) {
  const record = isRecord6(value) ? value : undefined;
  return Math.max(0, Math.floor(numberValue(record?.messageCount ?? record?.message_count, 0)));
}
function chatPreview(value) {
  const record = isRecord6(value) ? value : undefined;
  return boundedPreview(record?.lastMessagePreview ?? record?.last_message_preview);
}
function chatUpdatedAt(value) {
  const record = isRecord6(value) ? value : undefined;
  return numberValue(record?.updatedAt ?? record?.updated_at, 0);
}
function normalizedChat(value) {
  const id = chatId(value);
  if (!id)
    return;
  return {
    id,
    name: chatName(value),
    messageCount: chatMessageCount(value),
    lastMessagePreview: chatPreview(value),
    updatedAt: chatUpdatedAt(value),
    ...isRecord6(value) && typeof value.isGroup === "boolean" ? { isGroup: value.isGroup } : {}
  };
}
function makeOptionList(options) {
  return options.map(([value, label]) => ({ value, label }));
}
function setText(element, value) {
  element.textContent = value;
}
function safeDestroy(handle) {
  try {
    handle?.destroy?.();
  } catch {}
}
function safeUpdate(handle, props) {
  try {
    handle?.update?.(props);
  } catch {}
}
function createCharacterDisplayRuntime(options) {
  const root = options.root;
  const document = options.document ?? root.ownerDocument;
  const adapter = options.adapter;
  let homepageSettings = cloneSettings2(options.homepageSettings ?? options.settings);
  let characterTabSettings = cloneSettings2(options.characterTabSettings ?? options.settings);
  let editingSurface = options.surface ?? "characters-tab";
  let settings = resolveCharacterDisplaySettings({
    surface: editingSurface,
    homepageSettings,
    characterTabSettings
  }).display;
  let scopeLabel = options.scopeLabel ?? null;
  let selection = null;
  let activeId = null;
  let mounted = false;
  let destroyed = false;
  let generation = 0;
  let libraryGeneration = 0;
  let abortController;
  let libraryAbortController;
  let surface;
  let gridSurface;
  let nodes;
  let activeCharacter = null;
  let chats = [];
  let worldBooks = [];
  let thisChatCharacters = [];
  let thisChatActive = false;
  const controls = new Map;
  const cleanups = [];
  const surfaceCleanups = [];
  const gridSurfaceCleanups = [];
  let chatCleanups = [];
  let worldBookCleanups = [];
  const componentCandidates = () => {
    const candidates = [];
    if (isRecord6(adapter)) {
      if (adapter.components)
        candidates.push(adapter.components);
      if (isRecord6(adapter.ctx) && adapter.ctx.components)
        candidates.push(adapter.ctx.components);
      candidates.push(adapter);
    }
    return candidates;
  };
  const findComponent = (name) => {
    return firstMethod(componentCandidates(), name);
  };
  const clearChatListeners = () => {
    while (chatCleanups.length > 0) {
      const cleanup = chatCleanups.pop();
      try {
        cleanup?.();
      } catch {}
    }
  };
  const clearWorldBookListeners = () => {
    while (worldBookCleanups.length > 0) {
      const cleanup = worldBookCleanups.pop();
      try {
        cleanup?.();
      } catch {}
    }
  };
  const createField = (labelText, key) => {
    const field = document.createElement("div");
    field.dataset.characterDisplayField = key;
    field.style.minWidth = "0";
    field.style.display = "grid";
    field.style.gap = "6px";
    const label = document.createElement("span");
    label.dataset.characterDisplayLabel = key;
    label.textContent = labelText;
    const target = document.createElement("div");
    target.dataset.characterDisplayControl = key;
    target.style.minWidth = "0";
    target.setAttribute("aria-label", labelText);
    field.append(label, target);
    return { field, target, label };
  };
  const mountFallbackSwitch = (target, label, value, onChange) => {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = value;
    input.setAttribute("aria-label", label);
    input.dataset.characterDisplayFallback = "switch";
    const listener = () => onChange(input.checked);
    input.addEventListener("change", listener);
    target.replaceChildren(input);
    return {
      updateFallback(next) {
        input.checked = Boolean(next);
      },
      destroyFallback() {
        input.removeEventListener("change", listener);
      }
    };
  };
  const mountFallbackRange = (target, label, value, min, max, onChange) => {
    const input = document.createElement("input");
    input.type = "range";
    input.min = String(min);
    input.max = String(max);
    input.step = "1";
    input.value = String(value);
    input.setAttribute("aria-label", label);
    input.dataset.characterDisplayFallback = "range";
    const listener = () => onChange(Number(input.value));
    input.addEventListener("input", listener);
    input.addEventListener("change", listener);
    target.replaceChildren(input);
    return {
      updateFallback(next) {
        input.value = String(numberValue(next, value));
      },
      destroyFallback() {
        input.removeEventListener("input", listener);
        input.removeEventListener("change", listener);
      }
    };
  };
  const mountFallbackSelect = (target, label, value, choices, multiple, onChange) => {
    const select = document.createElement("select");
    select.setAttribute("aria-label", label);
    select.dataset.characterDisplayFallback = multiple ? "multi-select" : "select";
    if (multiple)
      select.multiple = true;
    for (const [choiceValue, choiceLabel] of choices) {
      const option = document.createElement("option");
      option.value = choiceValue;
      option.textContent = choiceLabel;
      select.append(option);
    }
    const listener = () => {
      if (multiple)
        onChange([...select.selectedOptions].map((option) => option.value));
      else
        onChange(select.value);
    };
    select.addEventListener("change", listener);
    target.replaceChildren(select);
    const apply = (next) => {
      const source = multiple && Array.isArray(next) ? next.map(String) : [String(next ?? "")];
      const values = new Set(source);
      for (const option of [...select.options])
        option.selected = values.has(option.value);
    };
    apply(value);
    return {
      updateFallback: apply,
      destroyFallback() {
        select.removeEventListener("change", listener);
      }
    };
  };
  const mountControl = (key, methodName, target, props, fallback) => {
    const method = findComponent(methodName);
    if (!method) {
      controls.set(key, fallback());
      return;
    }
    try {
      const mountedHandle = method.fn.call(method.owner, target, props);
      controls.set(key, { handle: isRecord6(mountedHandle) ? mountedHandle : undefined });
    } catch {
      controls.set(key, fallback());
    }
  };
  const applyCharacterDetails = () => {
    if (!nodes)
      return;
    nodes.characterDetails.replaceChildren();
    const id = activeId;
    if (!id) {
      setText(nodes.characterDetails, "No active character");
      return;
    }
    const name = characterName(activeCharacter, selectionName(selection) ?? id);
    const heading = document.createElement("strong");
    heading.textContent = name;
    nodes.characterDetails.append(heading);
    const record = characterRecord(activeCharacter);
    const creator = stringValue2(record?.creator);
    const tags = Array.isArray(record?.tags) ? record.tags.filter((item) => typeof item === "string").slice(0, settings.maxVisibleTags) : [];
    if (creator && settings.visibleMetadata.includes("creator")) {
      const creatorLine = document.createElement("span");
      creatorLine.textContent = `Creator: ${creator}`;
      nodes.characterDetails.append(creatorLine);
    }
    if (settings.visibleMetadata.includes("tags") && tags.length > 0) {
      const tagsLine = document.createElement("span");
      tagsLine.textContent = `Tags: ${tags.join(", ")}`;
      nodes.characterDetails.append(tagsLine);
    }
    nodes.characterDetails.dataset.characterId = id;
  };
  const renderChats = (status) => {
    if (!nodes)
      return;
    clearChatListeners();
    nodes.chatList.replaceChildren();
    setText(nodes.chatStatus, status);
    nodes.chatStatus.dataset.state = status.toLowerCase().startsWith("failed") ? "error" : "ready";
    for (const chat of chats.slice(0, 100)) {
      const item = document.createElement("li");
      item.dataset.characterDisplayChat = chat.id;
      item.style.minHeight = "48px";
      item.style.display = "grid";
      item.style.gap = "2px";
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = chat.name;
      button.setAttribute("aria-label", `Open chat ${chat.name}`);
      button.dataset.characterDisplayChatAction = "open";
      const listener = () => {
        if (destroyed || !activeId)
          return;
        methodResult([adapter], "openChat", chat.id, activeId);
      };
      button.addEventListener("click", listener);
      chatCleanups.push(() => button.removeEventListener("click", listener));
      const meta = document.createElement("span");
      meta.textContent = `${chat.messageCount} messages`;
      meta.dataset.characterDisplayChatMeta = "count";
      const preview = document.createElement("span");
      preview.textContent = boundedPreview(chat.lastMessagePreview);
      preview.dataset.characterDisplayChatPreview = "true";
      item.append(button, meta, preview);
      nodes.chatList.append(item);
    }
  };
  const renderWorldBooks = (status) => {
    if (!nodes)
      return;
    clearWorldBookListeners();
    nodes.worldBookList.replaceChildren();
    setText(nodes.worldBookStatus, status);
    nodes.worldBookStatus.dataset.state = status.toLowerCase().startsWith("failed") ? "error" : "ready";
    for (const book of worldBooks.slice(0, 100)) {
      const item = document.createElement("li");
      item.dataset.characterDisplayWorldBook = book.id;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = book.name;
      button.setAttribute("aria-label", `Open world book ${book.name}`);
      button.dataset.characterDisplayWorldBookAction = "open";
      const listener = () => {
        if (destroyed)
          return;
        methodResult([adapter], "openWorldBook", book.id);
      };
      button.addEventListener("click", listener);
      worldBookCleanups.push(() => button.removeEventListener("click", listener));
      item.append(button);
      nodes.worldBookList.append(item);
    }
  };
  const clearSurfaceListeners = () => {
    while (surfaceCleanups.length > 0) {
      const cleanup = surfaceCleanups.pop();
      try {
        cleanup?.();
      } catch {}
    }
  };
  const destroySurface = () => {
    clearSurfaceListeners();
    safeDestroy(surface);
    surface = undefined;
  };
  const clearGridSurfaceListeners = () => {
    while (gridSurfaceCleanups.length > 0) {
      const cleanup = gridSurfaceCleanups.pop();
      try {
        cleanup?.();
      } catch {}
    }
  };
  const destroyGridSurface = () => {
    clearGridSurfaceListeners();
    safeDestroy(gridSurface);
    gridSurface = undefined;
  };
  const invokeSurfaceNavigation = (event, payload) => {
    const record = isRecord6(payload) ? payload : undefined;
    const id = stringValue2(record?.characterId) ?? activeId;
    if (!id)
      return;
    if (event === "select") {
      const nextSelection = {
        ...selection ?? { characterId: null },
        characterId: id,
        surface: editingSurface
      };
      selection = nextSelection;
      try {
        options.onSelectionChange?.(nextSelection);
      } catch {}
    } else if (event === "open")
      methodResult([adapter], "openCharacter", id);
    else if (event === "edit")
      methodResult([adapter], "editCharacter", id);
    else if (event === "toggleFavorite")
      methodResult([adapter], "toggleFavorite", id);
    else if (event === "toggleBatch")
      methodResult([adapter], "toggleBatch", id, record?.selected === true);
  };
  const mountCharacterSurface = (id) => {
    if (!nodes)
      return;
    const method = firstMethod([adapter], "mountHostSurface");
    if (!method)
      return;
    try {
      const mountedSurface = method.fn.call(method.owner, nodes.cardTarget, CARD_SURFACE_ID, {
        characterId: id,
        batchMode: false,
        isSelected: false
      });
      if (!isRecord6(mountedSurface))
        return;
      surface = mountedSurface;
      if (typeof surface.on !== "function")
        return;
      for (const event of ["open", "edit", "toggleFavorite", "toggleBatch"]) {
        try {
          const unsubscribe = surface.on(event, (payload) => {
            if (!destroyed && id === activeId)
              invokeSurfaceNavigation(event, payload);
          });
          if (typeof unsubscribe === "function")
            surfaceCleanups.push(unsubscribe);
        } catch {}
      }
    } catch {
      setText(nodes.characterDetails, "Character preview unavailable");
    }
  };
  const gridProps = () => ({
    characters: thisChatCharacters.slice(0, 100),
    filterTab: settings.defaultFilter,
    sortField: settings.defaultSort,
    sortDirection: "desc",
    viewMode: settings.viewMode,
    ...selection?.scope ? { scope: selection.scope } : {},
    ...activeId ? { selectedCharacterId: activeId } : {}
  });
  const mountThisChatGrid = () => {
    if (!nodes || !thisChatActive)
      return;
    if (gridSurface) {
      safeUpdate(gridSurface, gridProps());
      return;
    }
    const method = firstMethod([adapter], "mountHostSurface");
    if (!method)
      return;
    try {
      const mountedSurface = method.fn.call(method.owner, nodes.libraryTarget, GRID_SURFACE_ID, gridProps());
      if (!isRecord6(mountedSurface))
        return;
      gridSurface = mountedSurface;
      if (typeof gridSurface.on !== "function")
        return;
      for (const event of ["select", "open", "edit", "toggleFavorite", "toggleBatch"]) {
        try {
          const unsubscribe = gridSurface.on(event, (payload) => {
            if (!destroyed && thisChatActive)
              invokeSurfaceNavigation(event, payload);
          });
          if (typeof unsubscribe === "function")
            gridSurfaceCleanups.push(unsubscribe);
        } catch {}
      }
    } catch {
      nodes.libraryTarget.textContent = "This chat characters unavailable";
    }
  };
  const beginThisChatLoad = () => {
    if (!nodes || !thisChatActive)
      return;
    libraryGeneration += 1;
    const requestGeneration = libraryGeneration;
    libraryAbortController?.abort();
    libraryAbortController = typeof AbortController === "undefined" ? undefined : new AbortController;
    thisChatCharacters = [];
    destroyGridSurface();
    nodes.libraryTarget.replaceChildren();
    nodes.thisChatChip.setAttribute("aria-busy", "true");
    const request = methodResult([adapter], "listThisChatCharacters", libraryAbortController?.signal);
    if (!request || typeof request.then !== "function") {
      nodes.thisChatChip.removeAttribute("aria-busy");
      nodes.libraryTarget.textContent = "This chat characters unavailable";
      return;
    }
    Promise.resolve(request).then((value) => {
      if (destroyed || !mounted || !thisChatActive || requestGeneration !== libraryGeneration)
        return;
      thisChatCharacters = Array.isArray(value) ? value.slice(0, 100) : [];
      nodes?.thisChatChip.removeAttribute("aria-busy");
      mountThisChatGrid();
    }).catch(() => {
      if (destroyed || !mounted || !thisChatActive || requestGeneration !== libraryGeneration)
        return;
      nodes?.thisChatChip.removeAttribute("aria-busy");
      if (nodes)
        nodes.libraryTarget.textContent = "Failed to load this chat characters";
    });
  };
  const beginSelectionLoad = (nextSelection) => {
    if (!nodes)
      return;
    const id = selectionId(nextSelection);
    const previousId = activeId;
    activeId = id;
    selection = nextSelection;
    if (previousId === id) {
      applyCharacterDetails();
      mountThisChatGrid();
      return;
    }
    generation += 1;
    const requestGeneration = generation;
    abortController?.abort();
    abortController = typeof AbortController === "undefined" ? undefined : new AbortController;
    destroySurface();
    activeCharacter = null;
    chats = [];
    worldBooks = [];
    nodes.cardTarget.replaceChildren();
    if (!id) {
      applyCharacterDetails();
      renderChats("No active character");
      renderWorldBooks("No active character");
      return;
    }
    applyCardTargetMetrics(nodes.cardTarget, settings);
    mountCharacterSurface(id);
    applyCharacterDetails();
    renderChats("Loading chats...");
    renderWorldBooks("Loading attached world books...");
    if (thisChatActive)
      beginThisChatLoad();
    const signal = abortController?.signal;
    const characterRequest = methodResult([adapter], "getCharacter", id);
    if (characterRequest && typeof characterRequest.then === "function") {
      Promise.resolve(characterRequest).then((value) => {
        if (destroyed || !mounted || requestGeneration !== generation || activeId !== id)
          return;
        activeCharacter = value;
        applyCharacterDetails();
        const worldBookRequest = methodResult([adapter], "listAttachedWorldBooks", value, signal);
        if (!worldBookRequest || typeof worldBookRequest.then !== "function") {
          renderWorldBooks("Attached world books unavailable");
          return;
        }
        Promise.resolve(worldBookRequest).then((result) => {
          if (destroyed || !mounted || requestGeneration !== generation || activeId !== id)
            return;
          const rows = Array.isArray(result) ? result : [];
          worldBooks = rows.filter((row) => isRecord6(row) && typeof row.id === "string" && typeof row.name === "string").slice(0, 100);
          renderWorldBooks(worldBooks.length > 0 ? `${worldBooks.length} attached world book${worldBooks.length === 1 ? "" : "s"}` : "No attached world books");
        }).catch(() => {
          if (destroyed || !mounted || requestGeneration !== generation || activeId !== id)
            return;
          worldBooks = [];
          renderWorldBooks("Failed to load attached world books");
        });
      }).catch(() => {
        if (destroyed || !mounted || requestGeneration !== generation || activeId !== id)
          return;
        setText(nodes?.characterDetails ?? root, "Character details unavailable");
        renderWorldBooks("Attached world books unavailable");
      });
    }
    const chatRequest = methodResult([adapter], "listChatsForCharacter", id, signal);
    if (chatRequest && typeof chatRequest.then === "function") {
      Promise.resolve(chatRequest).then((value) => {
        if (destroyed || !mounted || requestGeneration !== generation || activeId !== id)
          return;
        const rows = Array.isArray(value) ? value : [];
        chats = rows.map(normalizedChat).filter((chat) => chat !== undefined).slice(0, 100);
        renderChats(chats.length > 0 ? `${chats.length} chat${chats.length === 1 ? "" : "s"}` : "No chats found");
      }).catch(() => {
        if (destroyed || !mounted || requestGeneration !== generation || activeId !== id)
          return;
        chats = [];
        renderChats("Failed to load chats");
      });
    } else {
      renderChats("Chats unavailable");
    }
  };
  const applySettings = () => {
    if (!nodes)
      return;
    root.dataset.enabled = String(settings.enabled);
    root.dataset.density = settings.density;
    root.dataset.footerMode = settings.footerMode;
    root.dataset.viewMode = settings.viewMode;
    root.dataset.defaultSort = settings.defaultSort;
    root.dataset.defaultFilter = settings.defaultFilter;
    root.style.setProperty("--character-display-thumbnail-width", `${settings.thumbnailWidth}px`);
    root.style.setProperty("--character-display-thumbnail-height", `${settings.thumbnailHeight}px`);
    applyCardTargetMetrics(nodes.cardTarget, settings);
    const updates = {
      surface: editingSurface,
      useHomepageSettings: settings.useHomepageSettings,
      thumbnailWidth: settings.thumbnailWidth,
      thumbnailHeight: settings.thumbnailHeight,
      tagRows: settings.tagRows,
      maxVisibleTags: settings.maxVisibleTags,
      density: settings.density,
      footerMode: settings.footerMode,
      viewMode: settings.viewMode,
      defaultSort: settings.defaultSort,
      defaultFilter: settings.defaultFilter,
      visibleMetadata: [...settings.visibleMetadata]
    };
    for (const [key, value] of Object.entries(updates)) {
      const binding = controls.get(key);
      if (!binding)
        continue;
      safeUpdate(binding.handle, { value, checked: value });
      try {
        binding.updateFallback?.(value);
      } catch {}
    }
    applyCharacterDetails();
    mountThisChatGrid();
  };
  const updateSettings = (nextSettings) => {
    if (destroyed)
      return;
    if (editingSurface === "homepage")
      homepageSettings = cloneSettings2(nextSettings);
    else
      characterTabSettings = cloneSettings2(nextSettings);
    settings = resolveCharacterDisplaySettings({
      surface: editingSurface,
      homepageSettings,
      characterTabSettings
    }).display;
    if (!settings.enabled) {
      teardownMount();
      return;
    }
    if (!mounted)
      mount();
    applySettings();
  };
  const commitSettings = (patch) => {
    if (destroyed)
      return;
    const source = editingSurface === "homepage" ? homepageSettings : characterTabSettings;
    const next = cloneSettings2({
      ...source,
      ...patch,
      visibleMetadata: patch.visibleMetadata ? [...patch.visibleMetadata] : [...source.visibleMetadata]
    });
    if (editingSurface === "homepage")
      homepageSettings = next;
    else
      characterTabSettings = next;
    settings = resolveCharacterDisplaySettings({
      surface: editingSurface,
      homepageSettings,
      characterTabSettings
    }).display;
    try {
      const result = options.onSettingsChange?.(editingSurface, cloneSettings2(next));
      if (result && typeof result.catch === "function") {
        result.catch(() => {
          return;
        });
      }
    } catch {}
    applySettings();
  };
  const mountSettingsControls = (settingsSection) => {
    const controlsRoot = document.createElement("div");
    controlsRoot.dataset.characterDisplayControls = "true";
    controlsRoot.style.display = "grid";
    controlsRoot.style.gridTemplateColumns = "repeat(auto-fit, minmax(180px, 1fr))";
    controlsRoot.style.gap = "12px";
    controlsRoot.style.minWidth = "0";
    const surfaceField = createField("Settings for", "surface");
    mountControl("surface", "mountSelect", surfaceField.target, {
      value: editingSurface,
      options: makeOptionList(SURFACE_OPTIONS),
      ariaLabel: "Settings for",
      onChange: (value) => {
        const nextSurface = value === "homepage" ? "homepage" : "characters-tab";
        if (nextSurface === editingSurface)
          return;
        editingSurface = nextSurface;
        settings = resolveCharacterDisplaySettings({
          surface: editingSurface,
          homepageSettings,
          characterTabSettings
        }).display;
        teardownMount();
        mount();
        beginSelectionLoad(selection);
      }
    }, () => mountFallbackSelect(surfaceField.target, "Settings for", editingSurface, SURFACE_OPTIONS, false, (value) => {
      const nextSurface = value === "homepage" ? "homepage" : "characters-tab";
      if (nextSurface === editingSurface)
        return;
      editingSurface = nextSurface;
      settings = resolveCharacterDisplaySettings({
        surface: editingSurface,
        homepageSettings,
        characterTabSettings
      }).display;
      teardownMount();
      mount();
      beginSelectionLoad(selection);
    }));
    controlsRoot.append(surfaceField.field);
    const useHomepage = createField("Use homepage settings", "useHomepageSettings");
    mountControl("useHomepageSettings", "mountSwitch", useHomepage.target, {
      checked: settings.useHomepageSettings,
      ariaLabel: "Use homepage settings",
      onChange: (value) => commitSettings({ useHomepageSettings: Boolean(value) })
    }, () => mountFallbackSwitch(useHomepage.target, "Use homepage settings", settings.useHomepageSettings, (value) => commitSettings({ useHomepageSettings: value })));
    controlsRoot.append(useHomepage.field);
    const width = createField("Thumbnail width", "thumbnailWidth");
    mountControl("thumbnailWidth", "mountRangeSlider", width.target, {
      label: "Thumbnail width",
      min: 96,
      max: 360,
      step: 1,
      integer: true,
      value: settings.thumbnailWidth,
      onCommit: (value) => commitSettings({ thumbnailWidth: value })
    }, () => mountFallbackRange(width.target, "Thumbnail width", settings.thumbnailWidth, 96, 360, (value) => commitSettings({ thumbnailWidth: value })));
    controlsRoot.append(width.field);
    const height = createField("Thumbnail height", "thumbnailHeight");
    mountControl("thumbnailHeight", "mountRangeSlider", height.target, {
      label: "Thumbnail height",
      min: 120,
      max: 520,
      step: 1,
      integer: true,
      value: settings.thumbnailHeight,
      onCommit: (value) => commitSettings({ thumbnailHeight: value })
    }, () => mountFallbackRange(height.target, "Thumbnail height", settings.thumbnailHeight, 120, 520, (value) => commitSettings({ thumbnailHeight: value })));
    controlsRoot.append(height.field);
    const tagRows = createField("Tag rows", "tagRows");
    mountControl("tagRows", "mountRangeSlider", tagRows.target, {
      label: "Tag rows",
      min: 0,
      max: 5,
      step: 1,
      integer: true,
      value: settings.tagRows,
      onCommit: (value) => commitSettings({ tagRows: value })
    }, () => mountFallbackRange(tagRows.target, "Tag rows", settings.tagRows, 0, 5, (value) => commitSettings({ tagRows: value })));
    controlsRoot.append(tagRows.field);
    const maxTags = createField("Max visible tags", "maxVisibleTags");
    mountControl("maxVisibleTags", "mountRangeSlider", maxTags.target, {
      label: "Max visible tags",
      min: 1,
      max: 20,
      step: 1,
      integer: true,
      value: settings.maxVisibleTags,
      onCommit: (value) => commitSettings({ maxVisibleTags: value })
    }, () => mountFallbackRange(maxTags.target, "Max visible tags", settings.maxVisibleTags, 1, 20, (value) => commitSettings({ maxVisibleTags: value })));
    controlsRoot.append(maxTags.field);
    const density = createField("Density", "density");
    mountControl("density", "mountSelect", density.target, {
      value: settings.density,
      options: makeOptionList(DENSITY_OPTIONS),
      ariaLabel: "Density",
      onChange: (value) => commitSettings({ density: value })
    }, () => mountFallbackSelect(density.target, "Density", settings.density, DENSITY_OPTIONS, false, (value) => commitSettings({ density: String(value) })));
    controlsRoot.append(density.field);
    const footer = createField("Footer", "footerMode");
    mountControl("footerMode", "mountSelect", footer.target, {
      value: settings.footerMode,
      options: makeOptionList(FOOTER_OPTIONS),
      ariaLabel: "Footer",
      onChange: (value) => commitSettings({ footerMode: value })
    }, () => mountFallbackSelect(footer.target, "Footer", settings.footerMode, FOOTER_OPTIONS, false, (value) => commitSettings({ footerMode: String(value) })));
    controlsRoot.append(footer.field);
    const view = createField("View", "viewMode");
    mountControl("viewMode", "mountSelect", view.target, {
      value: settings.viewMode,
      options: makeOptionList(VIEW_OPTIONS),
      ariaLabel: "View",
      onChange: (value) => commitSettings({ viewMode: value })
    }, () => mountFallbackSelect(view.target, "View", settings.viewMode, VIEW_OPTIONS, false, (value) => commitSettings({ viewMode: String(value) })));
    controlsRoot.append(view.field);
    const sort = createField("Sort", "defaultSort");
    mountControl("defaultSort", "mountSelect", sort.target, {
      value: settings.defaultSort,
      options: makeOptionList(SORT_OPTIONS),
      ariaLabel: "Sort",
      onChange: (value) => commitSettings({ defaultSort: value })
    }, () => mountFallbackSelect(sort.target, "Sort", settings.defaultSort, SORT_OPTIONS, false, (value) => commitSettings({ defaultSort: String(value) })));
    controlsRoot.append(sort.field);
    const filter = createField("Filter", "defaultFilter");
    mountControl("defaultFilter", "mountSelect", filter.target, {
      value: settings.defaultFilter,
      options: makeOptionList(FILTER_OPTIONS),
      ariaLabel: "Filter",
      onChange: (value) => commitSettings({ defaultFilter: value })
    }, () => mountFallbackSelect(filter.target, "Filter", settings.defaultFilter, FILTER_OPTIONS, false, (value) => commitSettings({ defaultFilter: String(value) })));
    controlsRoot.append(filter.field);
    const metadata = createField("Visible metadata", "visibleMetadata");
    mountControl("visibleMetadata", "mountMultiSelect", metadata.target, {
      value: [...settings.visibleMetadata],
      options: makeOptionList(METADATA_OPTIONS),
      ariaLabel: "Visible metadata",
      onChange: (value) => commitSettings({ visibleMetadata: value.filter((item) => item === "creator" || item === "tags") })
    }, () => mountFallbackSelect(metadata.target, "Visible metadata", [...settings.visibleMetadata], METADATA_OPTIONS, true, (value) => {
      const values = Array.isArray(value) ? value : [value];
      commitSettings({ visibleMetadata: values.filter((item) => item === "creator" || item === "tags") });
    }));
    controlsRoot.append(metadata.field);
    settingsSection.append(controlsRoot);
    return controlsRoot;
  };
  const makeNodes = () => {
    root.replaceChildren();
    root.dataset.lumiverseModule = "character_display";
    root.setAttribute("role", "region");
    root.setAttribute("aria-label", "Character display settings");
    root.style.display = "grid";
    root.style.gap = "16px";
    root.style.minWidth = "0";
    const settingsSection = document.createElement("section");
    settingsSection.dataset.characterDisplaySettings = "true";
    settingsSection.setAttribute("aria-label", "Character display controls");
    const settingsHeading = document.createElement("h2");
    settingsHeading.textContent = "Character display";
    settingsHeading.style.margin = "0";
    settingsSection.append(settingsHeading);
    const controlsRoot = mountSettingsControls(settingsSection);
    const scopeRow = document.createElement("div");
    scopeRow.dataset.characterDisplayScopeRow = "true";
    const scopeTitle = document.createElement("span");
    scopeTitle.textContent = "Library scope: ";
    const scope = document.createElement("span");
    scope.dataset.characterDisplayScope = "true";
    scope.setAttribute("aria-readonly", "true");
    scope.textContent = scopeLabel ?? "Unavailable";
    scopeRow.append(scopeTitle, scope);
    settingsSection.append(scopeRow);
    const previewSection = document.createElement("section");
    previewSection.dataset.characterDisplayPreview = "true";
    previewSection.setAttribute("aria-label", "Active character preview");
    const previewHeading = document.createElement("h2");
    previewHeading.textContent = "Active character preview";
    previewHeading.style.margin = "0";
    const cardTarget = document.createElement("div");
    cardTarget.dataset.characterDisplayCardSurface = "true";
    applyCardTargetMetrics(cardTarget, settings);
    cardTarget.style.minHeight = "120px";
    cardTarget.style.display = "grid";
    cardTarget.style.placeItems = "stretch";
    cardTarget.style.overflow = "hidden";
    const characterDetails = document.createElement("div");
    characterDetails.dataset.characterDisplayCharacter = "true";
    characterDetails.style.display = "grid";
    characterDetails.style.gap = "4px";
    const worldBookStatus = document.createElement("p");
    worldBookStatus.dataset.characterDisplayWorldBookStatus = "true";
    worldBookStatus.setAttribute("aria-live", "polite");
    const worldBookList = document.createElement("ul");
    worldBookList.dataset.characterDisplayWorldBooks = "true";
    worldBookList.setAttribute("aria-label", "Attached world books");
    previewSection.append(previewHeading, cardTarget, characterDetails, worldBookStatus, worldBookList);
    const librarySection = document.createElement("section");
    librarySection.dataset.characterDisplayLibrary = "true";
    librarySection.setAttribute("aria-label", "Character library filters");
    const libraryHeading = document.createElement("h2");
    libraryHeading.textContent = "Character library";
    const thisChatChip = document.createElement("button");
    thisChatChip.type = "button";
    thisChatChip.textContent = "This chat";
    thisChatChip.setAttribute("aria-label", "Show characters in this chat");
    thisChatChip.setAttribute("aria-pressed", String(thisChatActive));
    thisChatChip.dataset.characterDisplayThisChat = "true";
    const libraryTarget = document.createElement("div");
    libraryTarget.dataset.characterDisplayGridSurface = "true";
    const onThisChat = () => {
      if (destroyed)
        return;
      thisChatActive = !thisChatActive;
      thisChatChip.setAttribute("aria-pressed", String(thisChatActive));
      if (thisChatActive) {
        beginThisChatLoad();
        return;
      }
      libraryGeneration += 1;
      libraryAbortController?.abort();
      libraryAbortController = undefined;
      thisChatCharacters = [];
      destroyGridSurface();
      libraryTarget.replaceChildren();
    };
    thisChatChip.addEventListener("click", onThisChat);
    cleanups.push(() => thisChatChip.removeEventListener("click", onThisChat));
    librarySection.append(libraryHeading, thisChatChip, libraryTarget);
    const chatsSection = document.createElement("section");
    chatsSection.dataset.characterDisplayChats = "true";
    chatsSection.setAttribute("aria-label", "Character chats");
    const chatsHeading = document.createElement("h2");
    chatsHeading.textContent = "Chats";
    chatsHeading.style.margin = "0";
    const chatStatus = document.createElement("p");
    chatStatus.dataset.characterDisplayChatStatus = "true";
    chatStatus.setAttribute("aria-live", "polite");
    const chatList = document.createElement("ul");
    chatList.dataset.characterDisplayChatList = "true";
    chatList.style.display = "grid";
    chatList.style.gap = "8px";
    chatList.style.maxHeight = "320px";
    chatList.style.overflow = "auto";
    chatList.style.margin = "0";
    chatList.style.padding = "0";
    chatsSection.append(chatsHeading, chatStatus, chatList);
    root.append(settingsSection, previewSection, librarySection, chatsSection);
    return {
      settingsSection,
      controls: controlsRoot,
      scope,
      cardTarget,
      characterDetails,
      worldBookStatus,
      worldBookList,
      thisChatChip,
      libraryTarget,
      chatStatus,
      chatList
    };
  };
  const teardownMount = () => {
    abortController?.abort();
    abortController = undefined;
    libraryAbortController?.abort();
    libraryAbortController = undefined;
    generation += 1;
    libraryGeneration += 1;
    destroySurface();
    destroyGridSurface();
    clearChatListeners();
    clearWorldBookListeners();
    for (const binding of controls.values()) {
      safeDestroy(binding.handle);
      try {
        binding.destroyFallback?.();
      } catch {}
    }
    controls.clear();
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop();
      try {
        cleanup?.();
      } catch {}
    }
    if (mounted) {
      root.replaceChildren();
      root.removeAttribute("data-lumiverse-module");
      root.removeAttribute("data-enabled");
      root.removeAttribute("data-density");
      root.removeAttribute("data-footer-mode");
      root.removeAttribute("data-view-mode");
      root.removeAttribute("data-default-sort");
      root.removeAttribute("data-default-filter");
      for (const property of ["display", "gap", "min-width", "--character-display-thumbnail-width", "--character-display-thumbnail-height"]) {
        root.style.removeProperty(property);
      }
    }
    nodes = undefined;
    mounted = false;
    activeCharacter = null;
    chats = [];
    worldBooks = [];
    thisChatCharacters = [];
    activeId = null;
  };
  const mount = () => {
    if (destroyed || mounted || !settings.enabled)
      return;
    nodes = makeNodes();
    mounted = true;
    applySettings();
  };
  const runtime = {
    updateSettings(nextSettings) {
      updateSettings(nextSettings);
    },
    updateSelection(nextSelection) {
      if (destroyed)
        return;
      selection = nextSelection ?? null;
      if (!settings.enabled)
        return;
      if (!mounted)
        mount();
      if (mounted)
        beginSelectionLoad(selection);
    },
    updateScope(nextScope) {
      if (destroyed)
        return;
      scopeLabel = nextScope ?? null;
      if (nodes)
        nodes.scope.textContent = scopeLabel ?? "Unavailable";
    },
    destroy() {
      if (destroyed)
        return;
      destroyed = true;
      teardownMount();
    }
  };
  if (settings.enabled)
    mount();
  return runtime;
}

// src/modules/character_display/index.ts
var MODULE_ID3 = CHARACTER_DISPLAY_MODULE_ID;
var LEGACY_SETTINGS_KEY = CHARACTER_DISPLAY_SETTINGS_KEY;
var ENABLED_KEY = CHARACTER_DISPLAY_ENABLED_KEY;
var HOMEPAGE_SETTINGS_KEY = CHARACTER_DISPLAY_HOMEPAGE_SETTINGS_KEY;
var TAB_SETTINGS_KEY = CHARACTER_DISPLAY_TAB_SETTINGS_KEY;
function sameValue2(left, right) {
  if (Object.is(left, right))
    return true;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}
function toDispose2(value) {
  if (typeof value === "function")
    return value;
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return;
  const record = value;
  const destroy = record.destroy;
  if (typeof destroy === "function")
    return () => {
      destroy.call(record);
    };
  const dispose = record.dispose;
  if (typeof dispose === "function")
    return () => {
      dispose.call(record);
    };
  return;
}
function selectionValue(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const record = value;
  const characterId = typeof record.characterId === "string" && record.characterId.length > 0 ? record.characterId : null;
  const scope = record.scope === "mine" || record.scope === "shared" ? record.scope : undefined;
  const surface = record.surface === "homepage" || record.surface === "characters-tab" ? record.surface : undefined;
  const characterName = typeof record.characterName === "string" && record.characterName.length > 0 ? record.characterName : undefined;
  if (!characterId && !scope && !surface && !characterName)
    return null;
  return {
    characterId,
    ...scope ? { scope } : {},
    ...surface ? { surface } : {},
    ...characterName ? { characterName } : {}
  };
}
function scopeValue2(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return;
  const scope = value.scope;
  return scope === "mine" || scope === "shared" ? scope : undefined;
}
function scopeLabel(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const record = value;
  if (record.showBadge === false)
    return null;
  const scope = scopeValue2(record);
  return scope === "shared" ? "Shared" : scope === "mine" ? "Mine" : null;
}
function booleanSetting(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}
function surfaceValue(value) {
  return value === "homepage" ? "homepage" : "characters-tab";
}
function withEnabled(settings, enabled) {
  return { ...settings, enabled, visibleMetadata: [...settings.visibleMetadata] };
}
function callbackSurface(value) {
  return value === "homepage" || value === "characters-tab";
}
function createCharacterDisplayModule() {
  let running = false;
  let starting = false;
  let context;
  let settingsApi;
  let enabled = true;
  let homepageSettings = defaultCharacterDisplaySettings();
  let characterTabSettings = defaultCharacterDisplaySettings();
  let current = characterTabSettings;
  let stopSettingsWatches = [];
  let suppressSettingsRestart = false;
  let lifecycleGeneration = 0;
  let settingsWriteSequence = 0;
  let settingsWriteTail = Promise.resolve();
  let settingsWriteAbortController;
  let adapter;
  let runtime;
  let stopSettingsRegistration;
  let stopActiveSubscription;
  let stopScopeSubscription;
  let stylesActive = false;
  let activeSelection = null;
  let activeScope;
  let activeScopeLabel = null;
  const emitChanged = () => {
    if (!running)
      return;
    const selection = activeSelection;
    const scope = activeScope ?? selection?.scope;
    const payload = {
      characterId: selection?.characterId ?? null,
      ...scope ? { scope } : {},
      ...selection?.surface ? { surface: selection.surface } : {},
      settings: current
    };
    context?.bus?.emit("character-display/changed", payload);
  };
  const clearResources = () => {
    lifecycleGeneration += 1;
    settingsWriteSequence += 1;
    settingsWriteAbortController?.abort();
    settingsWriteAbortController = undefined;
    activeSelection = null;
    activeScope = undefined;
    activeScopeLabel = null;
    try {
      runtime?.destroy();
    } catch {}
    runtime = undefined;
    for (const dispose of [stopActiveSubscription, stopScopeSubscription, stopSettingsRegistration]) {
      try {
        dispose?.();
      } catch {}
    }
    stopActiveSubscription = undefined;
    stopScopeSubscription = undefined;
    stopSettingsRegistration = undefined;
    adapter = undefined;
    if (stylesActive) {
      try {
        context?.styles.clear();
      } catch {}
      stylesActive = false;
    }
  };
  const persistSurfaceSettingsNow = async (requestedSurface, nextValue, activationContext, activationAdapter, activationGeneration, writeSequence) => {
    if (!isCurrentActivation(activationContext, activationAdapter, activationGeneration))
      return;
    const surface = surfaceValue(requestedSurface);
    const source = nextValue !== null && typeof nextValue === "object" && !Array.isArray(nextValue) ? nextValue : undefined;
    const requestedEnabled = booleanSetting(source?.enabled, enabled);
    const normalized = normalizeCharacterDisplaySettings(nextValue);
    const next = { ...normalized, enabled: requestedEnabled, visibleMetadata: [...normalized.visibleMetadata] };
    const previous = surface === "homepage" ? homepageSettings : characterTabSettings;
    const enabledChanged = requestedEnabled !== enabled;
    if (sameValue2(previous, next) && !enabledChanged)
      return;
    const writeAbortController = typeof AbortController === "undefined" ? undefined : new AbortController;
    settingsWriteAbortController = writeAbortController;
    try {
      await activationAdapter.applyBrowserDefaults(surface, next, writeAbortController?.signal);
    } catch {
      return;
    } finally {
      if (settingsWriteAbortController === writeAbortController)
        settingsWriteAbortController = undefined;
    }
    if (!isCurrentActivation(activationContext, activationAdapter, activationGeneration))
      return;
    const api = settingsApi;
    if (!api)
      return;
    suppressSettingsRestart = true;
    let committed = false;
    try {
      await api.set(surface === "homepage" ? HOMEPAGE_SETTINGS_KEY : TAB_SETTINGS_KEY, next);
      if (!isCurrentActivation(activationContext, activationAdapter, activationGeneration))
        return;
      if (enabledChanged)
        await api.set(ENABLED_KEY, requestedEnabled);
      if (!isCurrentActivation(activationContext, activationAdapter, activationGeneration))
        return;
      if (surface === "homepage")
        homepageSettings = next;
      else
        characterTabSettings = next;
      enabled = requestedEnabled;
      refreshCurrentSettings();
      committed = true;
    } catch {} finally {
      suppressSettingsRestart = false;
    }
    if (!committed || !isCurrentActivation(activationContext, activationAdapter, activationGeneration))
      return;
    if (writeSequence === settingsWriteSequence)
      restartForSettings();
  };
  const persistSurfaceSettings = (requestedSurface, nextValue, activationContext, activationAdapter, activationGeneration) => {
    const writeSequence = ++settingsWriteSequence;
    const write = settingsWriteTail.then(() => persistSurfaceSettingsNow(requestedSurface, nextValue, activationContext, activationAdapter, activationGeneration, writeSequence));
    settingsWriteTail = write.catch(() => {
      return;
    });
    return write;
  };
  const renderSettings = (root, activationContext, activationAdapter, activationGeneration) => {
    if (!running || context !== activationContext || lifecycleGeneration !== activationGeneration)
      return () => {
        return;
      };
    current = resolveCharacterDisplaySettings({
      surface: "characters-tab",
      homepageSettings,
      characterTabSettings
    }).display;
    const runtimeOptions = {
      root,
      settings: current,
      homepageSettings,
      characterTabSettings,
      surface: "characters-tab",
      adapter: activationAdapter,
      scopeLabel: activeScopeLabel,
      document: root.ownerDocument,
      onSettingsChange: (...args) => {
        const requestedSurface = args.length > 1 && callbackSurface(args[0]) ? args[0] : "characters-tab";
        const nextSettings = args.length > 1 ? args[1] : args[0];
        return persistSurfaceSettings(requestedSurface, nextSettings, activationContext, activationAdapter, activationGeneration);
      },
      onSelectionChange: (next) => {
        if (!isCurrentActivation(activationContext, activationAdapter, activationGeneration))
          return;
        const nextSelection = selectionValue(next);
        if (sameValue2(activeSelection, nextSelection))
          return;
        activeSelection = nextSelection;
        activeScope = activeSelection?.scope;
        emitChanged();
      }
    };
    const handle = createCharacterDisplayRuntime(runtimeOptions);
    if (!isCurrentActivation(activationContext, activationAdapter, activationGeneration)) {
      try {
        handle.destroy();
      } catch {}
      return () => {
        return;
      };
    }
    runtime?.destroy();
    runtime = handle;
    runtime.updateSelection(activeSelection);
    runtime.updateScope(activeScopeLabel);
    return () => {
      if (runtime === handle) {
        try {
          runtime.destroy();
        } catch {}
        runtime = undefined;
      } else {
        try {
          handle.destroy();
        } catch {}
      }
    };
  };
  const isCurrentActivation = (activationContext, activationAdapter, activationGeneration) => running && enabled && context === activationContext && adapter === activationAdapter && lifecycleGeneration === activationGeneration;
  const activate = () => {
    if (!context || !running || !enabled || adapter)
      return;
    const activationContext = context;
    const activationGeneration = lifecycleGeneration;
    let nextAdapter;
    try {
      nextAdapter = createCharacterDisplayHostAdapter(activationContext.host);
    } catch {
      return;
    }
    adapter = nextAdapter;
    if (!isCurrentActivation(activationContext, nextAdapter, activationGeneration))
      return;
    try {
      activationContext.styles.add(buildCharacterDisplayCss(homepageSettings), { scope: "global" });
      stylesActive = true;
    } catch {
      clearResources();
      return;
    }
    const onActive = (value) => {
      if (!isCurrentActivation(activationContext, nextAdapter, activationGeneration))
        return;
      const nextSelection = selectionValue(value);
      if (sameValue2(activeSelection, nextSelection))
        return;
      activeSelection = nextSelection;
      activeScope = nextSelection?.scope;
      runtime?.updateSelection(nextSelection);
      emitChanged();
    };
    const readActive = nextAdapter.readActiveCharacter ?? nextAdapter.getActiveCharacter;
    if (readActive) {
      try {
        const initial = readActive.call(nextAdapter);
        if (initial && typeof initial.then === "function") {
          Promise.resolve(initial).then((value) => {
            if (!isCurrentActivation(activationContext, nextAdapter, activationGeneration))
              return;
            onActive(value);
          }, () => {
            return;
          });
        } else {
          activeSelection = selectionValue(initial);
          activeScope = activeSelection?.scope;
        }
      } catch {
        activeSelection = null;
        activeScope = undefined;
      }
    }
    const subscribeActive = nextAdapter.subscribeActiveCharacter;
    if (subscribeActive) {
      try {
        stopActiveSubscription = toDispose2(subscribeActive.call(nextAdapter, onActive));
      } catch {
        stopActiveSubscription = undefined;
      }
    }
    const onScope = (value) => {
      if (!isCurrentActivation(activationContext, nextAdapter, activationGeneration))
        return;
      const nextScope = scopeValue2(value);
      const nextLabel = scopeLabel(value);
      if (nextScope === activeScope && nextLabel === activeScopeLabel)
        return;
      activeScope = nextScope;
      activeScopeLabel = nextLabel;
      if (activeSelection) {
        activeSelection = {
          ...activeSelection,
          ...nextScope ? { scope: nextScope } : {}
        };
      }
      runtime?.updateSelection(activeSelection);
      runtime?.updateScope(nextLabel);
      emitChanged();
    };
    try {
      stopScopeSubscription = toDispose2(activationContext.bus?.subscribe("library-scope/metadata", onScope));
    } catch {
      stopScopeSubscription = undefined;
    }
    stopSettingsRegistration = undefined;
    if (!isCurrentActivation(activationContext, nextAdapter, activationGeneration))
      return;
    runtime?.updateSelection(activeSelection);
    runtime?.updateScope(activeScopeLabel);
    emitChanged();
  };
  const refreshCurrentSettings = () => {
    current = resolveCharacterDisplaySettings({
      surface: "characters-tab",
      homepageSettings,
      characterTabSettings
    }).display;
  };
  const restartForSettings = () => {
    if (suppressSettingsRestart)
      return;
    clearResources();
    if (enabled) {
      activate();
      return;
    }
    emitChanged();
  };
  const applyEnabledSetting = (value) => {
    if (!running)
      return;
    const nextEnabled = booleanSetting(value, true);
    if (enabled === nextEnabled)
      return;
    enabled = nextEnabled;
    homepageSettings = withEnabled(homepageSettings, enabled);
    characterTabSettings = withEnabled(characterTabSettings, enabled);
    refreshCurrentSettings();
    restartForSettings();
  };
  const applySurfaceSettings = (surfaceInput, value) => {
    if (!running)
      return;
    const surface = surfaceValue(surfaceInput);
    const next = withEnabled(normalizeCharacterDisplaySettings(value), enabled);
    const previous = surface === "homepage" ? homepageSettings : characterTabSettings;
    if (sameValue2(previous, next))
      return;
    if (surface === "homepage")
      homepageSettings = next;
    else
      characterTabSettings = next;
    refreshCurrentSettings();
    restartForSettings();
  };
  return {
    id: MODULE_ID3,
    async start(moduleContext) {
      if (running || starting)
        return;
      starting = true;
      const startGeneration = ++lifecycleGeneration;
      context = moduleContext;
      settingsApi = requireSuiteSettings(moduleContext ?? {});
      const api = settingsApi;
      const isCurrentStart = () => startGeneration === lifecycleGeneration && context === moduleContext && starting;
      const [savedEnabled, savedHomepage, savedTab, savedLegacy] = await Promise.all([
        api.get(ENABLED_KEY),
        api.get(HOMEPAGE_SETTINGS_KEY),
        api.get(TAB_SETTINGS_KEY),
        api.get(LEGACY_SETTINGS_KEY)
      ]);
      if (!isCurrentStart())
        return;
      const legacyRecord = savedLegacy !== null && typeof savedLegacy === "object" && !Array.isArray(savedLegacy) ? savedLegacy : undefined;
      const legacySettings = normalizeCharacterDisplaySettings(savedLegacy);
      const nextEnabled = booleanSetting(savedEnabled, booleanSetting(legacyRecord?.enabled, true));
      const canonicalSettings = (value, fallback) => {
        const normalized = normalizeCharacterDisplaySettings(value === undefined ? fallback : value);
        if (value === null || typeof value !== "object" || Array.isArray(value))
          return withEnabled(normalized, nextEnabled);
        return {
          ...value,
          ...normalized,
          enabled: nextEnabled,
          visibleMetadata: [...normalized.visibleMetadata]
        };
      };
      const nextHomepage = canonicalSettings(savedHomepage === undefined ? legacyRecord ?? undefined : savedHomepage, defaultCharacterDisplaySettings());
      const legacyTab = legacyRecord ? { ...legacyRecord, useHomepageSettings: legacySettings.useHomepageSettings } : undefined;
      const nextTab = canonicalSettings(savedTab === undefined ? legacyTab : savedTab, defaultCharacterDisplaySettings());
      if (!sameValue2(savedEnabled, nextEnabled)) {
        await api.set(ENABLED_KEY, nextEnabled);
        if (!isCurrentStart())
          return;
      }
      if (!sameValue2(savedHomepage, nextHomepage)) {
        await api.set(HOMEPAGE_SETTINGS_KEY, nextHomepage);
        if (!isCurrentStart())
          return;
      }
      if (!sameValue2(savedTab, nextTab)) {
        await api.set(TAB_SETTINGS_KEY, nextTab);
        if (!isCurrentStart())
          return;
      }
      if (savedLegacy !== undefined) {
        await api.remove(LEGACY_SETTINGS_KEY);
        if (!isCurrentStart())
          return;
      }
      enabled = nextEnabled;
      homepageSettings = withEnabled(nextHomepage, enabled);
      characterTabSettings = withEnabled(nextTab, enabled);
      refreshCurrentSettings();
      running = true;
      starting = false;
      stopSettingsWatches = [
        toDispose2(api.watch(ENABLED_KEY, (value) => applyEnabledSetting(value))) ?? (() => {
          return;
        }),
        toDispose2(api.watch(HOMEPAGE_SETTINGS_KEY, (value) => applySurfaceSettings("homepage", value))) ?? (() => {
          return;
        }),
        toDispose2(api.watch(TAB_SETTINGS_KEY, (value) => applySurfaceSettings("characters-tab", value))) ?? (() => {
          return;
        })
      ];
      if (enabled)
        activate();
    },
    stop() {
      if (!running && !starting && !context && !settingsApi)
        return;
      running = false;
      starting = false;
      lifecycleGeneration += 1;
      for (const dispose of stopSettingsWatches.splice(0)) {
        try {
          dispose();
        } catch {}
      }
      clearResources();
      context = undefined;
      settingsApi = undefined;
    }
  };
}

// src/modules/portrait_dock/settings-model.ts
var PORTRAIT_DOCK_SETTINGS_KEY = buildSettingPath("portrait_dock", "portraitDockSettings");
var PORTRAIT_DOCK_SETTINGS_VERSION = 1;
var DEFAULTS4 = {
  version: PORTRAIT_DOCK_SETTINGS_VERSION,
  enabled: false,
  mode: "side-right",
  defaultDockSide: "right",
  defaultAspectRatioLock: false,
  dockSide: "right",
  open: false,
  openAtOriginalSize: true,
  pinned: true,
  rememberSizePosition: true,
  snapToEdge: true,
  hoverControls: true,
  hoverControlSize: 28,
  aspectRatioLocked: false,
  minWidth: 180,
  minHeight: 180,
  maxWidth: 720,
  maxHeight: 860,
  rect: { x: 0, y: 0, width: 360, height: 520 },
  lastPortrait: null
};
var MODES = new Set(["floating", "side-left", "side-right"]);
function isDockSide(value) {
  return value === "left" || value === "right" || value === "floating";
}
function record4(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function finite5(value) {
  return typeof value === "number" && Number.isFinite(value);
}
function clamp(value, fallback, min, max) {
  return finite5(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
function copySettings2(settings) {
  return {
    ...settings,
    rect: { ...settings.rect },
    lastPortrait: settings.lastPortrait && typeof settings.lastPortrait === "object" ? { ...settings.lastPortrait } : settings.lastPortrait
  };
}
function defaultPortraitDockSettings() {
  return copySettings2(DEFAULTS4);
}
function normalizePortraitDockSettings(value) {
  const out = defaultPortraitDockSettings();
  if (!record4(value))
    return out;
  if (typeof value.enabled === "boolean")
    out.enabled = value.enabled;
  if (value.defaultDockSide === "left" || value.defaultDockSide === "right")
    out.defaultDockSide = value.defaultDockSide;
  if (typeof value.defaultAspectRatioLock === "boolean")
    out.defaultAspectRatioLock = value.defaultAspectRatioLock;
  if (typeof value.mode === "string" && MODES.has(value.mode)) {
    out.mode = value.mode;
  } else if (value.mode === undefined && isDockSide(value.dockSide)) {
    out.mode = value.dockSide === "left" ? "side-left" : value.dockSide === "right" ? "side-right" : "floating";
  }
  out.dockSide = out.mode === "side-left" ? "left" : out.mode === "side-right" ? "right" : "floating";
  if (typeof value.open === "boolean")
    out.open = value.open;
  if (typeof value.openAtOriginalSize === "boolean")
    out.openAtOriginalSize = value.openAtOriginalSize;
  if (typeof value.pinned === "boolean")
    out.pinned = value.pinned;
  if (typeof value.rememberSizePosition === "boolean")
    out.rememberSizePosition = value.rememberSizePosition;
  if (typeof value.snapToEdge === "boolean")
    out.snapToEdge = value.snapToEdge;
  if (typeof value.hoverControls === "boolean")
    out.hoverControls = value.hoverControls;
  out.hoverControlSize = clamp(value.hoverControlSize, out.hoverControlSize, 16, 64);
  if (typeof value.aspectRatioLocked === "boolean")
    out.aspectRatioLocked = value.aspectRatioLocked;
  else
    out.aspectRatioLocked = out.defaultAspectRatioLock;
  out.minWidth = clamp(value.minWidth, out.minWidth, 80, 1200);
  out.minHeight = clamp(value.minHeight, out.minHeight, 80, 1200);
  out.maxWidth = clamp(value.maxWidth, out.maxWidth, 80, 2000);
  out.maxHeight = clamp(value.maxHeight, out.maxHeight, 80, 2000);
  if (out.maxWidth < out.minWidth)
    out.maxWidth = out.minWidth;
  if (out.maxHeight < out.minHeight)
    out.maxHeight = out.minHeight;
  const rect = record4(value.rect) ? value.rect : undefined;
  out.rect = {
    x: clamp(rect?.x, out.rect.x, -1e4, 1e4),
    y: clamp(rect?.y, out.rect.y, -1e4, 1e4),
    width: clamp(rect?.width, out.rect.width, out.minWidth, out.maxWidth),
    height: clamp(rect?.height, out.rect.height, out.minHeight, out.maxHeight)
  };
  if (value.lastPortrait === null)
    out.lastPortrait = null;
  else if (record4(value.lastPortrait) && typeof value.lastPortrait.imageUrl === "string" && typeof value.lastPortrait.displayName === "string") {
    out.lastPortrait = { imageUrl: value.lastPortrait.imageUrl, displayName: value.lastPortrait.displayName };
  } else if (typeof value.lastPortrait === "string")
    out.lastPortrait = value.lastPortrait;
  return out;
}

// src/modules/portrait_dock/index.ts
function createPortraitDockModule() {
  return createProductivityHostSurfaceModule({
    id: "portrait_dock",
    surfaceId: "portrait_dock.workspace",
    settingsKey: PORTRAIT_DOCK_SETTINGS_KEY,
    coreSettingsKey: "portraitDockSettings",
    normalize: normalizePortraitDockSettings,
    enabled: (settings) => settings.enabled,
    mountPoint: () => "chat_surface_side"
  });
}

// src/modules/lorebook_token_counts/index.ts
var MODULE_ID4 = "lorebook_token_counts";
var LOREBOOK_TOKEN_COUNTS_ENABLED_KEY = buildSettingPath(MODULE_ID4, "enabled");
var ROW_DECORATOR_TARGET = "[data-world-book-entry-row]";
var BADGE_SELECTOR = "[data-lumiverse-token-count-badge]";
var NATIVE_CELL_SELECTOR = "[data-world-book-token-cell]";
var MAX_BATCH_SIZE = 64;
var MODULE_STYLES2 = String.raw`
[data-lumiverse-module="lorebook_token_counts"][data-lumiverse-token-count-badge]{align-items:center;background:var(--lumiverse-fill-medium,rgba(127,127,127,.14));border:1px solid var(--lumiverse-border,rgba(127,127,127,.28));border-radius:999px;color:var(--lumiverse-text-muted,currentColor);display:inline-flex;font:600 .75rem/1 system-ui;justify-content:center;margin-inline-start:6px;min-height:24px;min-width:48px;padding:3px 7px;white-space:nowrap}
[data-lumiverse-module="lorebook_token_counts"][data-state="counting"]{opacity:.72}
[data-lumiverse-module="lorebook_token_counts"][data-state="error"]{color:var(--lumiverse-danger,#dc4c64)}
`;
function isRecord7(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}
function versionPart(value) {
  if (typeof value === "number" && Number.isFinite(value))
    return String(value);
  if (typeof value === "string" && value.length > 0)
    return value;
  return;
}
function entrySnapshot(value) {
  if (!isRecord7(value))
    return;
  const id = nonEmptyString(value.id ?? value.uid ?? value.entryId);
  if (!id || typeof value.content !== "string")
    return;
  const updatedAt = versionPart(value.updated_at) ?? versionPart(value.updatedAt);
  const revision = versionPart(value.revision);
  return {
    id,
    content: value.content,
    ...updatedAt === undefined ? {} : { updatedAt },
    ...revision === undefined ? {} : { revision }
  };
}
function countResult(value) {
  if (!isRecord7(value))
    return;
  const candidate = value.total_tokens ?? value.token_count ?? value.count;
  if (typeof candidate !== "number" || !Number.isFinite(candidate) || candidate < 0 || !Number.isInteger(candidate))
    return;
  return {
    count: candidate,
    approximate: value.approximate === true,
    model: nonEmptyString(value.model)
  };
}
function fnv1a32(text) {
  let hash = 2166136261;
  for (let index = 0;index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
function ownedBadge(node, uuid) {
  const element = node;
  if (!uuid)
    return element.getAttribute("data-lumiverse-module") === MODULE_ID4;
  return element.getAttribute("data-spindle-extension-root") === uuid || element.getAttribute("data-spindle-ext") === uuid;
}
function renderBadge(badge, result) {
  const text = `${result.approximate ? "~" : ""}${result.count.toLocaleString()}`;
  if (badge.textContent !== text)
    badge.textContent = text;
  badge.dataset.state = "ready";
  badge.dataset.approximate = result.approximate ? "true" : "false";
  badge.setAttribute("aria-label", `${result.approximate ? "Approximately " : ""}${result.count.toLocaleString()} tokens`);
}
async function listBookEntries(host, bookId) {
  const listed = await host.worldBooks?.entries.list(bookId);
  return listed?.data ?? [];
}
function createLorebookTokenCountsModule() {
  let context;
  let settings;
  let running = false;
  let enabled = true;
  let generation = 0;
  let reconcileSerial = 0;
  let decoratorHandle;
  let stopSettingsWatch;
  let stopCountUpdates;
  let reconcileQueued = false;
  let stylesActive = false;
  const decoratedRows = new Map;
  const activeCounts = new Map;
  const cachedCounts = new Map;
  const latestVersions = new Map;
  const isCurrent = (expected) => running && enabled && generation === expected;
  const countIdentity = (bookId, entryId) => `${bookId}:${entryId}`;
  const updateFromBus = (payload) => {
    if (!running || !enabled)
      return;
    for (const decorated of decoratedRows.values()) {
      if (decorated.bookId !== payload.bookId || decorated.entryId !== payload.entryId)
        continue;
      const badge = decorated.row.querySelector(BADGE_SELECTOR);
      if (!badge)
        continue;
      renderBadge(badge, payload);
      const version = badge.dataset.fingerprint;
      if (version)
        cachedCounts.set(countIdentity(payload.bookId, payload.entryId), { version, result: payload });
    }
  };
  const ensureBadge = (row, bookId, entryId, uuid) => {
    const existing = row.querySelector(BADGE_SELECTOR);
    if (existing && ownedBadge(existing, uuid)) {
      existing.dataset.bookId = bookId;
      existing.dataset.entryId = entryId;
      return existing;
    }
    const doc = ownerDocumentOf(row);
    if (!doc)
      throw new Error("TOKEN_COUNT_OWNER_DOCUMENT_UNAVAILABLE");
    const badge = doc.createElement("span");
    badge.dataset.lumiverseTokenCountBadge = "true";
    badge.dataset.lumiverseModule = MODULE_ID4;
    badge.dataset.bookId = bookId;
    badge.dataset.entryId = entryId;
    badge.dataset.state = "counting";
    badge.textContent = "...";
    badge.setAttribute("role", "status");
    badge.setAttribute("aria-label", "Counting tokens");
    if (uuid) {
      badge.dataset.spindleExtensionRoot = uuid;
      badge.dataset.spindleExt = uuid;
    }
    row.append(badge);
    context?.bus?.emit("tokens/refresh-requested", { bookId, entryId });
    return badge;
  };
  const entryVersion = (entry, rowRevision) => {
    const revision = versionPart(rowRevision) ?? entry.revision;
    const base = entry.updatedAt === undefined ? `content:${entry.content.length}:${fnv1a32(entry.content)}` : `updated:${entry.updatedAt}`;
    return revision === undefined ? base : `${base}:revision:${revision}`;
  };
  const cachedResult = (identity, version) => {
    const cached = cachedCounts.get(identity);
    if (!cached)
      return;
    if (cached.version !== version) {
      cachedCounts.delete(identity);
      return;
    }
    return cached.result;
  };
  const applyResult = (item, result, activeContext, expected, emit) => {
    if (!isCurrent(expected) || !item.row.isConnected || item.badge.dataset.fingerprint !== item.version)
      return;
    renderBadge(item.badge, result);
    if (!emit)
      return;
    activeContext.bus?.emit("tokens/count-updated", {
      bookId: item.bookId,
      entryId: item.entry.id,
      count: result.count,
      approximate: result.approximate,
      model: result.model
    });
  };
  const applyError = (item, expected) => {
    if (!isCurrent(expected) || !item.row.isConnected || item.badge.dataset.fingerprint !== item.version)
      return;
    item.badge.dataset.state = "error";
    item.badge.textContent = "—";
    item.badge.setAttribute("aria-label", "Token count unavailable");
  };
  const attachWork = (promise, item, activeContext, expected, emit) => {
    promise.then((result) => {
      applyResult(item, result, activeContext, expected, emit);
    }).catch(() => {
      applyError(item, expected);
    });
  };
  const yieldBetweenBatches = () => {
    const { promise, resolve } = Promise.withResolvers();
    setTimeout(resolve, 0);
    return promise;
  };
  const reconcile = async (expected, serial) => {
    const activeContext = context;
    if (!activeContext || !isCurrent(expected))
      return;
    const groups = new Map;
    const uuid = readExtensionInstallationId(activeContext.host);
    for (const decorated of decoratedRows.values()) {
      const native = decorated.row.querySelector(NATIVE_CELL_SELECTOR);
      const owned = decorated.row.querySelector(BADGE_SELECTOR);
      if (native) {
        if (owned && ownedBadge(owned, uuid))
          owned.remove();
        continue;
      }
      const rows = groups.get(decorated.bookId) ?? [];
      rows.push(decorated);
      groups.set(decorated.bookId, rows);
    }
    for (const [bookId, rows] of groups) {
      let values;
      try {
        values = await listBookEntries(activeContext.host, bookId);
      } catch {
        continue;
      }
      if (!isCurrent(expected))
        return;
      const entries = new Map;
      for (const value of values) {
        const entry = entrySnapshot(value);
        if (entry)
          entries.set(entry.id, entry);
      }
      const workItems = new Map;
      for (const decorated of rows) {
        if (!isCurrent(expected) || !decorated.row.isConnected)
          continue;
        const entry = entries.get(decorated.entryId);
        if (!entry)
          continue;
        const badge = ensureBadge(decorated.row, bookId, entry.id, uuid);
        const identity = countIdentity(bookId, entry.id);
        const version = entryVersion(entry, decorated.row.dataset.worldBookEntryRevision);
        const workKey = `${identity}:${version}`;
        const latest = latestVersions.get(identity);
        if (!latest || serial >= latest.serial)
          latestVersions.set(identity, { version, serial });
        if (badge.dataset.fingerprint === version && badge.dataset.state === "ready")
          continue;
        badge.dataset.fingerprint = version;
        badge.dataset.state = "counting";
        badge.textContent = "...";
        const cached = cachedResult(identity, version);
        if (cached) {
          renderBadge(badge, cached);
          continue;
        }
        const existing = activeCounts.get(workKey);
        const item = { row: decorated.row, badge, bookId, entry, version };
        if (existing) {
          attachWork(existing, item, activeContext, expected, false);
          continue;
        }
        let work = workItems.get(workKey);
        if (!work) {
          const { promise, resolve, reject } = Promise.withResolvers();
          work = {
            key: workKey,
            identity,
            version,
            text: entry.content,
            promise,
            resolve,
            reject
          };
          workItems.set(workKey, work);
          activeCounts.set(workKey, promise);
        }
        attachWork(work.promise, item, activeContext, expected, true);
      }
      const pending = [...workItems.values()];
      const tokens = activeContext.host.tokens;
      for (let offset = 0;offset < pending.length; offset += MAX_BATCH_SIZE) {
        if (!isCurrent(expected) || !tokens) {
          for (const work of pending.slice(offset))
            work.reject(new Error("TOKEN_COUNT_STALE"));
          return;
        }
        const batch = pending.slice(offset, offset + MAX_BATCH_SIZE);
        try {
          const rawResults = await Promise.all(batch.map((work) => tokens.countText(work.text)));
          if (!isCurrent(expected)) {
            for (const work of batch)
              work.reject(new Error("TOKEN_COUNT_STALE"));
            return;
          }
          batch.forEach((work, index) => {
            const result = countResult(rawResults[index]);
            if (!result) {
              work.reject(new Error("TOKEN_COUNT_UNAVAILABLE"));
              return;
            }
            if (latestVersions.get(work.identity)?.version === work.version) {
              cachedCounts.set(work.identity, { version: work.version, result });
            }
            work.resolve(result);
            activeCounts.delete(work.key);
          });
        } catch (error) {
          for (const work of batch) {
            work.reject(error);
            activeCounts.delete(work.key);
          }
        }
        if (offset + MAX_BATCH_SIZE < pending.length)
          await yieldBetweenBatches();
      }
    }
  };
  const scheduleReconcile = () => {
    if (reconcileQueued || !running || !enabled)
      return;
    reconcileQueued = true;
    const expected = generation;
    const serial = reconcileSerial + 1;
    reconcileSerial = serial;
    queueMicrotask(() => {
      reconcileQueued = false;
      reconcile(expected, serial);
    });
  };
  const decorateRow = (element) => {
    if (!(element instanceof HTMLElement))
      return;
    const row = element;
    const entryId = row.dataset.worldBookEntryRow;
    const bookId = bookIdFromScopedRow(row);
    if (!entryId || !bookId)
      return;
    decoratedRows.set(row, { row, bookId, entryId });
    const view = ownerDocumentOf(row)?.defaultView;
    const Observer = view?.MutationObserver;
    const observer = Observer ? new Observer(() => {
      const nextId = row.dataset.worldBookEntryRow;
      const nextBook = bookIdFromScopedRow(row);
      if (nextId && nextBook)
        decoratedRows.set(row, { row, bookId: nextBook, entryId: nextId });
      scheduleReconcile();
    }) : undefined;
    observer?.observe(row, {
      attributes: true,
      attributeFilter: ["data-world-book-entry-row", "data-world-book-entry-revision"],
      childList: true
    });
    scheduleReconcile();
    return () => {
      observer?.disconnect();
      const badge = row.querySelector(BADGE_SELECTOR);
      const uuid = context ? readExtensionInstallationId(context.host) : undefined;
      if (badge && ownedBadge(badge, uuid))
        badge.remove();
      decoratedRows.delete(row);
    };
  };
  const deactivate = () => {
    generation += 1;
    reconcileSerial += 1;
    reconcileQueued = false;
    decoratorHandle?.destroy();
    decoratorHandle = undefined;
    for (const decorated of [...decoratedRows.values()]) {
      const badge = decorated.row.querySelector(BADGE_SELECTOR);
      const uuid = context ? readExtensionInstallationId(context.host) : undefined;
      if (badge && ownedBadge(badge, uuid))
        badge.remove();
    }
    decoratedRows.clear();
    activeCounts.clear();
    latestVersions.clear();
    if (stylesActive) {
      context?.styles.clear();
      stylesActive = false;
    }
  };
  const activate = () => {
    const activeContext = context;
    if (!activeContext || decoratorHandle || !running || !enabled)
      return;
    generation += 1;
    if (!stylesActive) {
      activeContext.styles.add(MODULE_STYLES2, { scope: "global" });
      stylesActive = true;
    }
    const register = activeContext.host.registerDomDecorator;
    if (typeof register !== "function")
      return;
    decoratorHandle = register({
      target: ROW_DECORATOR_TARGET,
      decorate: decorateRow
    });
    scheduleReconcile();
  };
  return {
    id: MODULE_ID4,
    async start(nextContext) {
      if (running)
        return;
      if (!nextContext)
        throw new Error("LOREBOOK_TOKEN_COUNTS_CONTEXT_REQUIRED");
      context = nextContext;
      settings = requireSuiteSettings(nextContext);
      const startGeneration = generation + 1;
      generation = startGeneration;
      const saved = await settings.get(LOREBOOK_TOKEN_COUNTS_ENABLED_KEY);
      if (generation !== startGeneration || context !== nextContext)
        return;
      enabled = saved !== false;
      if (saved === undefined)
        await settings.set(LOREBOOK_TOKEN_COUNTS_ENABLED_KEY, true);
      if (generation !== startGeneration || context !== nextContext)
        return;
      running = true;
      stopSettingsWatch = settings.watch(LOREBOOK_TOKEN_COUNTS_ENABLED_KEY, (value) => {
        const nextEnabled = value !== false;
        if (nextEnabled === enabled)
          return;
        enabled = nextEnabled;
        if (enabled)
          activate();
        else
          deactivate();
      });
      stopCountUpdates = nextContext.bus?.on("tokens/count-updated", updateFromBus);
      if (enabled)
        activate();
    },
    stop() {
      if (!running && !context)
        return;
      running = false;
      stopSettingsWatch?.();
      stopSettingsWatch = undefined;
      stopCountUpdates?.();
      stopCountUpdates = undefined;
      deactivate();
      settings = undefined;
      context = undefined;
      cachedCounts.clear();
      latestVersions.clear();
    }
  };
}

// src/modules/lorebook_workspace/types.ts
var LOREBOOK_WORKSPACE_MODULE_ID = "lorebook_workspace";
var LOREBOOK_WORKSPACE_SETTINGS_KEY = buildSettingPath(LOREBOOK_WORKSPACE_MODULE_ID, "lorebookWorkspaceSettings");
var DEFAULT_LOREBOOK_WORKSPACE_SETTINGS = Object.freeze({
  enabled: true,
  bookId: null,
  density: "default"
});
function defaultLorebookWorkspaceSettings() {
  return { ...DEFAULT_LOREBOOK_WORKSPACE_SETTINGS };
}
function normalizeLorebookWorkspaceSettings(value) {
  const normalized = { ...DEFAULT_LOREBOOK_WORKSPACE_SETTINGS };
  if (typeof value === "boolean") {
    normalized.enabled = value;
    return normalized;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return normalized;
  const source = value;
  if (typeof source.enabled === "boolean")
    normalized.enabled = source.enabled;
  const bookId = source.bookId ?? source.book_id;
  if (bookId === null || typeof bookId === "string" && bookId.trim().length === 0) {
    normalized.bookId = null;
  } else if (typeof bookId === "string" && bookId.trim().length > 0) {
    normalized.bookId = bookId.trim();
  }
  if (source.density === "compact" || source.density === "default")
    normalized.density = source.density;
  return normalized;
}
function isLorebookWorkspaceDensity(value) {
  return value === "default" || value === "compact";
}

// src/modules/lorebook_workspace/content-resize.ts
var CONTENT_TEXTAREA_SELECTOR = '[data-world-book-entry-editor="true"][data-density="compact"] [data-world-book-identity-content="true"] [data-content-flex-region="true"] textarea';
function observedBlockSize(entry) {
  const borderBox = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
  return borderBox?.blockSize ?? entry.contentRect.height;
}
function restoreTrackedTextarea(tracked) {
  tracked.observer.disconnect();
  tracked.section.style.flex = tracked.previous.sectionFlex;
  if (tracked.previous.sectionUserSized === undefined) {
    delete tracked.section.dataset.contentUserSized;
  } else {
    tracked.section.dataset.contentUserSized = tracked.previous.sectionUserSized;
  }
  tracked.field.style.flex = tracked.previous.fieldFlex;
  tracked.field.style.minHeight = tracked.previous.fieldMinHeight;
  tracked.wrapper.style.flex = tracked.previous.wrapperFlex;
  tracked.wrapper.style.height = tracked.previous.wrapperHeight;
  tracked.wrapper.style.minHeight = tracked.previous.wrapperMinHeight;
}
function ancestorMatching(start, predicate) {
  let current = start;
  while (current) {
    if (predicate(current))
      return current;
    current = current.parentElement;
  }
  return;
}
function installLorebookContentResizeTracking(root, options = {}) {
  const view = ownerDocumentOf(root)?.defaultView;
  const ResizeObserverConstructor = options.ResizeObserver ?? view?.ResizeObserver;
  const MutationObserverConstructor = options.MutationObserver ?? view?.MutationObserver;
  const layoutElementRect = options.layoutElementRect;
  if (!ResizeObserverConstructor || !MutationObserverConstructor)
    return () => {
      return;
    };
  const tracked = new Map;
  let scanScheduled = false;
  let disposed = false;
  const elementHeight = (element) => {
    const hostHeight = layoutElementRect?.(element).height;
    if (typeof hostHeight === "number" && Number.isFinite(hostHeight) && hostHeight > 0)
      return hostHeight;
    const rendered = element;
    return typeof rendered.offsetHeight === "number" ? rendered.offsetHeight : 0;
  };
  const textareaHeight = (textarea) => {
    const inlineHeight = Number.parseFloat(textarea.style.height);
    return Number.isFinite(inlineHeight) && inlineHeight > 0 ? inlineHeight : elementHeight(textarea);
  };
  const track = (textarea) => {
    if (tracked.has(textarea))
      return;
    const section = ancestorMatching(textarea, (node) => node.dataset.worldBookIdentityContent === "true");
    const field = ancestorMatching(textarea, (node) => node.dataset.contentFlexRegion === "true");
    const wrapper = textarea.parentElement;
    if (!section || !field || !wrapper)
      return;
    let trackedTextarea;
    const applyHeight = (height) => {
      if (!Number.isFinite(height) || height <= 0)
        return;
      const wrapperHeight = elementHeight(wrapper);
      if (!trackedTextarea.userSized && Math.abs(height - wrapperHeight) <= 1)
        return;
      trackedTextarea.userSized = true;
      section.dataset.contentUserSized = "true";
      section.style.flex = "0 0 auto";
      field.style.flex = "0 0 auto";
      field.style.minHeight = "0px";
      wrapper.style.flex = `0 0 ${height}px`;
      wrapper.style.height = `${height}px`;
      wrapper.style.minHeight = "0px";
    };
    const observer = new ResizeObserverConstructor((entries) => {
      for (const entry of entries) {
        if (entry.target !== textarea)
          continue;
        applyHeight(observedBlockSize(entry));
      }
    });
    trackedTextarea = {
      observer,
      applyHeight,
      section,
      field,
      wrapper,
      previous: {
        sectionFlex: section.style.flex,
        sectionUserSized: section.dataset.contentUserSized,
        fieldFlex: field.style.flex,
        fieldMinHeight: field.style.minHeight,
        wrapperFlex: wrapper.style.flex,
        wrapperHeight: wrapper.style.height,
        wrapperMinHeight: wrapper.style.minHeight
      },
      userSized: false
    };
    tracked.set(textarea, trackedTextarea);
    observer.observe(textarea);
    if (textarea.style.height)
      applyHeight(textareaHeight(textarea));
  };
  const scan = () => {
    scanScheduled = false;
    if (disposed)
      return;
    const active = new Set(root.querySelectorAll(CONTENT_TEXTAREA_SELECTOR));
    for (const textarea of active)
      track(textarea);
    for (const [textarea, trackedTextarea] of tracked) {
      if (active.has(textarea))
        continue;
      restoreTrackedTextarea(trackedTextarea);
      tracked.delete(textarea);
    }
  };
  const scheduleScan = () => {
    if (scanScheduled || disposed)
      return;
    scanScheduled = true;
    queueMicrotask(scan);
  };
  const mutationObserver = new MutationObserverConstructor((records) => {
    for (const record of records) {
      if (record.type === "childList") {
        scheduleScan();
        continue;
      }
      const textarea = record.target;
      const trackedTextarea = tracked.get(textarea);
      if (!trackedTextarea || textarea.tagName !== "TEXTAREA")
        continue;
      trackedTextarea.applyHeight(textareaHeight(textarea));
    }
  });
  mutationObserver.observe(root, {
    attributes: true,
    attributeFilter: ["style"],
    childList: true,
    subtree: true
  });
  scan();
  return () => {
    if (disposed)
      return;
    disposed = true;
    mutationObserver.disconnect();
    for (const [, trackedTextarea] of tracked) {
      restoreTrackedTextarea(trackedTextarea);
    }
    tracked.clear();
  };
}

// src/modules/lorebook_workspace/index.ts
var MODULE_ID5 = "lorebook_workspace";
var WORKSPACE_MOUNT_POINT = "lorebook_workspace";
var TABLE_SURFACE_ID = "world_book_entry_table";
var EDITOR_SURFACE_ID = "world_book_entry_editor";
var BOOK_SELECTED_EVENT = "lorebook-workspace/book-selected";
var HALF_ACTION_ID = "lumiverse_suite.lorebook.open_half";
var HALF_WORKSPACE_SURFACE_ID = "lorebook.half.workspace";
var ENHANCED_ACTION_ID = "lumiverse_suite.lorebook.open_enhanced";
var ENHANCED_WORKSPACE_SURFACE_ID = "lorebook.enhanced.workspace";
var HOST_CONTRACT_VERSION = 1;
var MODULE_STYLES3 = String.raw`
[data-lumiverse-module="lorebook_workspace"]{box-sizing:border-box;color:var(--lumiverse-text,inherit);display:grid;gap:12px;grid-template-columns:minmax(12rem,.8fr) minmax(18rem,1.2fr);min-height:0;min-width:0}
[data-lumiverse-module="lorebook_workspace"] [data-lumiverse-lorebook-table],
[data-lumiverse-module="lorebook_workspace"] [data-lumiverse-lorebook-editor]{min-width:0;min-height:0}
@media (max-width:720px){[data-lumiverse-module="lorebook_workspace"]{grid-template-columns:1fr}}
`;
function isRecord8(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function nonEmptyString2(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}
function extensionUuid2(context) {
  return readExtensionInstallationId(context.host);
}
function markOwned2(node, installedUuid) {
  node.setAttribute("data-lumiverse-module", MODULE_ID5);
  if (!installedUuid)
    return;
  node.setAttribute("data-spindle-extension-root", installedUuid);
  node.setAttribute("data-spindle-ext", installedUuid);
  node.setAttribute("data-lumiverse-installed-uuid", installedUuid);
}
function sameSettings2(left, right) {
  return left.enabled === right.enabled && left.bookId === right.bookId && left.density === right.density;
}
function sameStoredSettings2(value, expected) {
  try {
    return JSON.stringify(value) === JSON.stringify(expected);
  } catch {
    return false;
  }
}
function selectedEntryId(value) {
  if (!isRecord8(value))
    return;
  return nonEmptyString2(value.entryId ?? value.entry_id);
}
function selectedBook(value) {
  if (!isRecord8(value))
    return;
  const rawBookId = value.bookId ?? value.book_id;
  const bookId = rawBookId === null ? null : nonEmptyString2(rawBookId);
  if (rawBookId !== null && !bookId)
    return;
  const density = isLorebookWorkspaceDensity(value.density) ? value.density : undefined;
  return { bookId: bookId ?? null, density };
}
function parseInvocationPayload(value, fallbackBookId) {
  if (value === undefined) {
    return fallbackBookId ? { version: 1, bookId: fallbackBookId, source: "settings" } : null;
  }
  if (!isRecord8(value) || value.version !== 1)
    return null;
  const bookId = nonEmptyString2(value.bookId);
  if (!bookId)
    return null;
  const source = value.source;
  if (source !== "entry_table" && source !== "half_editor" && source !== "settings")
    return null;
  const entryId = value.entryId === undefined ? undefined : nonEmptyString2(value.entryId);
  if (value.entryId !== undefined && !entryId)
    return null;
  const invocationId = value.invocationId === undefined ? undefined : nonEmptyString2(value.invocationId);
  if (value.invocationId !== undefined && !invocationId)
    return null;
  return { version: 1, bookId, ...entryId ? { entryId } : {}, source, ...invocationId ? { invocationId } : {} };
}
function hostWorkspaceCommand(value, workspace) {
  if (!isRecord8(value) || value.command !== "close")
    return false;
  return value.ownerToken === workspace.ownerToken && value.generation === workspace.generation && value.invocationId === workspace.invocationId;
}
function createLorebookWorkspaceModule() {
  let context;
  let settings;
  let running = false;
  let starting = false;
  let lifecycleGeneration = 0;
  let current = defaultLorebookWorkspaceSettings();
  let stopSettingsWatch;
  let stopBusListener;
  let activeRoot;
  let tableTarget;
  let editorTarget;
  let tableHandle;
  let editorHandle;
  let selectedId;
  let activeDisposers = [];
  let stylesActive = false;
  let editorPermission = "unknown";
  let pendingPermission;
  let hostWorkspaces = [];
  let hostWorkspaceDisposers = [];
  let stopContentResizeTracking;
  let actionDisposers = [];
  const inflightInvocationIds = new Set;
  const isCurrent = (expectedGeneration, expectedContext) => running && current.enabled && lifecycleGeneration === expectedGeneration && context === expectedContext;
  const disposeActive = () => {
    lifecycleGeneration += 1;
    selectedId = undefined;
    editorPermission = "unknown";
    pendingPermission = undefined;
    for (const dispose of activeDisposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {}
    }
    tableHandle = undefined;
    editorHandle = undefined;
    tableTarget = undefined;
    editorTarget = undefined;
    try {
      activeRoot?.remove();
    } catch {}
    activeRoot = undefined;
    if (stylesActive) {
      try {
        context?.styles.clear();
      } catch {}
      stylesActive = false;
    }
  };
  const closeHostWorkspace = (workspace) => {
    workspace.generation += 1;
    if (workspace.invocationId)
      inflightInvocationIds.delete(workspace.invocationId);
    workspace.invocationId = null;
    try {
      workspace.handle.update?.({
        contractVersion: HOST_CONTRACT_VERSION,
        ownerToken: workspace.ownerToken,
        generation: workspace.generation,
        capabilities: ["close"],
        state: { open: false, bookId: null, entryId: null, invocationId: null, source: "entry_table" }
      });
    } catch {}
  };
  const closeHostWorkspaces = () => {
    for (const workspace of hostWorkspaces)
      closeHostWorkspace(workspace);
  };
  const disposeHostWorkspaces = () => {
    closeHostWorkspaces();
    stopContentResizeTracking?.();
    stopContentResizeTracking = undefined;
    for (const dispose of hostWorkspaceDisposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {}
    }
    hostWorkspaces = [];
    inflightInvocationIds.clear();
  };
  const disposeActions = () => {
    for (const dispose of actionDisposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {}
    }
  };
  const openHostWorkspace = (surfaceId, entryId = null, source = "settings", correlationId) => {
    const workspace = hostWorkspaces.find((candidate) => candidate.surfaceId === surfaceId);
    if (!workspace || !running || !current.enabled || !current.bookId)
      return false;
    for (const other of hostWorkspaces) {
      if (other !== workspace && other.invocationId)
        closeHostWorkspace(other);
    }
    if (workspace.invocationId)
      inflightInvocationIds.delete(workspace.invocationId);
    workspace.generation += 1;
    workspace.invocation += 1;
    workspace.invocationId = correlationId ?? `${surfaceId}:${workspace.generation}:${workspace.invocation}`;
    try {
      workspace.handle.update?.({
        contractVersion: HOST_CONTRACT_VERSION,
        ownerToken: workspace.ownerToken,
        generation: workspace.generation,
        capabilities: ["close"],
        state: {
          open: true,
          bookId: current.bookId,
          entryId,
          invocationId: workspace.invocationId,
          source
        }
      });
    } catch {}
    return true;
  };
  const hostSurfaces = (host) => {
    const mount = host.ui.mount;
    const mountHostSurface = host.components.mountHostSurface;
    if (typeof mount !== "function" || typeof mountHostSurface !== "function")
      return;
    return {
      mount: (point) => mount(asMount(point)),
      mountApp: host.ui.mountApp,
      mountHostSurface,
      geometry: host.ui.geometry
    };
  };
  const installHostWorkspaces = (activationContext) => {
    if (hostWorkspaces.length > 0)
      return;
    const surfaces = hostSurfaces(activationContext.host);
    if (!surfaces)
      return;
    let halfRoot;
    try {
      halfRoot = requireScopedHostRoot(surfaces.mount("lorebook_half_workspace"), "LOREBOOK_WORKSPACE_MOUNT_UNAVAILABLE");
    } catch {
      return;
    }
    const doc = ownerDocumentOf(halfRoot);
    if (!doc)
      return;
    const layoutElementRect = surfaces.geometry?.layoutElementRect;
    stopContentResizeTracking ??= installLorebookContentResizeTracking(halfRoot, {
      layoutElementRect: layoutElementRect ? (element) => {
        const rect = layoutElementRect(element);
        return typeof rect.height === "number" ? { height: rect.height } : { height: 0 };
      } : undefined
    });
    const ownerToken = extensionUuid2(activationContext) ?? MODULE_ID5;
    for (const surfaceId of [HALF_WORKSPACE_SURFACE_ID, ENHANCED_WORKSPACE_SURFACE_ID]) {
      try {
        let app;
        let target;
        if (surfaceId === HALF_WORKSPACE_SURFACE_ID) {
          target = halfRoot;
          target.style.display = "contents";
        } else {
          if (typeof surfaces.mountApp !== "function")
            continue;
          app = surfaces.mountApp({ position: "app-overlay", className: `lumiverse-${surfaceId}` });
          if (!app?.root)
            throw new Error("LOREBOOK_WORKSPACE_APP_MOUNT_UNAVAILABLE");
          target = doc.createElement("div");
          markOwned2(target, extensionUuid2(activationContext));
          app.root.append(target);
        }
        const workspace = {
          surfaceId,
          handle: surfaces.mountHostSurface(target, surfaceId, {
            contractVersion: HOST_CONTRACT_VERSION,
            ownerToken,
            generation: 0,
            capabilities: ["close"],
            state: { open: false, bookId: null, entryId: null, invocationId: null, source: "entry_table" }
          }),
          ownerToken,
          generation: 0,
          invocation: 0,
          invocationId: null
        };
        const unsubscribe = workspace.handle.on?.("command", (value) => {
          if (!hostWorkspaceCommand(value, workspace))
            return;
          workspace.generation += 1;
          if (workspace.invocationId)
            inflightInvocationIds.delete(workspace.invocationId);
          workspace.invocationId = null;
          try {
            workspace.handle.update?.({
              contractVersion: HOST_CONTRACT_VERSION,
              ownerToken: workspace.ownerToken,
              generation: workspace.generation,
              capabilities: ["close"],
              state: { open: false, bookId: null, entryId: null, invocationId: null, source: "entry_table" }
            });
          } catch {}
        });
        hostWorkspaces.push(workspace);
        hostWorkspaceDisposers.push(() => {
          try {
            unsubscribe?.();
          } finally {
            workspace.handle.destroy?.();
            if (surfaceId === HALF_WORKSPACE_SURFACE_ID)
              target.style.display = "";
          }
        });
        if (app)
          hostWorkspaceDisposers.push(() => {
            try {
              app?.destroy?.();
            } catch {}
          });
      } catch {
        disposeHostWorkspaces();
        return;
      }
    }
  };
  const installActions = (activationContext) => {
    if (actionDisposers.length > 0)
      return;
    const registerInputBarAction = activationContext.host.ui.registerInputBarAction;
    if (typeof registerInputBarAction !== "function")
      return;
    const actions = [
      {
        id: HALF_ACTION_ID,
        label: "Half-Screen Lorebook Editor",
        tooltip: "Half-Screen Lorebook Editor",
        surfaceId: HALF_WORKSPACE_SURFACE_ID,
        after: "worldBookEditor",
        order: 50,
        icon: "split-panel"
      },
      {
        id: ENHANCED_ACTION_ID,
        label: "Full-Screen Lorebook Editor",
        tooltip: "Full-Screen Lorebook Editor",
        surfaceId: ENHANCED_WORKSPACE_SURFACE_ID,
        after: HALF_ACTION_ID,
        order: 51,
        icon: "workspace-maximize"
      }
    ];
    try {
      for (const descriptor of actions) {
        const action = registerInputBarAction({
          id: descriptor.id,
          label: descriptor.label,
          tooltip: descriptor.tooltip,
          placement: "world_book.entry_toolbar",
          after: descriptor.after,
          iconName: descriptor.icon,
          enabled: true,
          order: descriptor.order,
          payloadVersion: 1,
          source: "entry_table"
        });
        const unsubscribe = action.onClick?.((payload) => {
          const invocation = parseInvocationPayload(payload, current.bookId);
          if (!invocation)
            return;
          if (invocation.invocationId && inflightInvocationIds.has(invocation.invocationId))
            return;
          if (invocation.bookId !== current.bookId) {
            current = normalizeLorebookWorkspaceSettings({ ...current, bookId: invocation.bookId });
            settings?.set(LOREBOOK_WORKSPACE_SETTINGS_KEY, current).catch(() => {
              return;
            });
            disposeActive();
            if (running && current.enabled)
              activate();
          }
          const opened = openHostWorkspace(descriptor.surfaceId, invocation.entryId ?? null, invocation.source, invocation.invocationId);
          if (opened && invocation.invocationId)
            inflightInvocationIds.add(invocation.invocationId);
        });
        actionDisposers.push(() => {
          try {
            unsubscribe?.();
          } finally {
            action.destroy?.();
          }
        });
      }
    } catch {
      disposeActions();
    }
  };
  const updateSurfaceProps = () => {
    const bookId = current.bookId;
    if (!bookId)
      return;
    const table = tableHandle;
    if (table?.update) {
      try {
        table.update({
          bookId,
          ...selectedId ? { selectedEntryId: selectedId } : {}
        });
      } catch {}
    }
    const editor = editorHandle;
    if (editor?.update && selectedId) {
      try {
        editor.update({ bookId, entryId: selectedId, density: current.density });
      } catch {}
    }
  };
  const ensureEditorPermission = async (activationContext, expectedGeneration) => {
    if (!isCurrent(expectedGeneration, activationContext))
      return false;
    if (editorPermission === "granted")
      return true;
    if (pendingPermission)
      return pendingPermission;
    const request = (async () => {
      try {
        const granted = await new PermissionBroker(activationContext.host).ensure("world_books", "edit world-book entries in Lorebook Workspace");
        if (!isCurrent(expectedGeneration, activationContext))
          return false;
        editorPermission = granted ? "granted" : "denied";
        return granted;
      } catch {
        if (isCurrent(expectedGeneration, activationContext))
          editorPermission = "denied";
        return false;
      }
    })();
    pendingPermission = request;
    request.finally(() => {
      if (pendingPermission === request)
        pendingPermission = undefined;
    });
    return request;
  };
  const mountEditorForSelection = async (activationContext, expectedGeneration) => {
    if (!isCurrent(expectedGeneration, activationContext) || !selectedId || !current.bookId)
      return;
    if (!await ensureEditorPermission(activationContext, expectedGeneration))
      return;
    if (!isCurrent(expectedGeneration, activationContext) || !selectedId || !current.bookId)
      return;
    const target = editorTarget;
    const mountHostSurface = activationContext.host.components.mountHostSurface;
    if (!target || typeof mountHostSurface !== "function")
      return;
    const bookId = current.bookId;
    const entryId = selectedId;
    if (editorHandle?.update) {
      try {
        editorHandle.update({ bookId, entryId, density: current.density });
        return;
      } catch {
        editorHandle = undefined;
      }
    }
    try {
      const mounted = mountHostSurface(target, EDITOR_SURFACE_ID, {
        bookId,
        entryId,
        density: current.density
      });
      if (!isRecord8(mounted))
        return;
      const handle = mounted;
      editorHandle = handle;
      activeDisposers.push(() => {
        try {
          handle.destroy?.();
        } catch {}
      });
    } catch {
      editorHandle = undefined;
    }
  };
  const handleSelection = (payload, activationContext, expectedGeneration) => {
    const entryId = selectedEntryId(payload);
    if (!entryId || !isCurrent(expectedGeneration, activationContext) || !current.bookId)
      return;
    selectedId = entryId;
    if (tableHandle?.update) {
      try {
        tableHandle.update({ bookId: current.bookId, selectedEntryId: entryId });
      } catch {}
    }
    mountEditorForSelection(activationContext, expectedGeneration);
  };
  const activate = () => {
    const activationContext = context;
    if (!activationContext || !running || !current.enabled || activeRoot || !current.bookId)
      return;
    const expectedGeneration = lifecycleGeneration;
    const surfaces = hostSurfaces(activationContext.host);
    if (!surfaces)
      return;
    let mountPoint;
    try {
      mountPoint = requireScopedHostRoot(surfaces.mount(WORKSPACE_MOUNT_POINT), "LOREBOOK_WORKSPACE_MOUNT_UNAVAILABLE");
    } catch {
      return;
    }
    const doc = ownerDocumentOf(mountPoint);
    if (!doc)
      return;
    const root = doc.createElement("section");
    markOwned2(root, extensionUuid2(activationContext));
    root.dataset.lumiverseLorebookWorkspace = "true";
    const table = doc.createElement("div");
    table.dataset.lumiverseLorebookTable = "true";
    markOwned2(table, extensionUuid2(activationContext));
    const editor = doc.createElement("div");
    editor.dataset.lumiverseLorebookEditor = "true";
    markOwned2(editor, extensionUuid2(activationContext));
    root.append(table, editor);
    mountPoint.append(root);
    activeRoot = root;
    tableTarget = table;
    editorTarget = editor;
    try {
      if (!stylesActive) {
        activationContext.styles.add(MODULE_STYLES3, { scope: "root" });
        stylesActive = true;
      }
      const mountedTable = surfaces.mountHostSurface(table, TABLE_SURFACE_ID, {
        bookId: current.bookId
      });
      if (!isRecord8(mountedTable))
        throw new Error("WORLD_BOOK_TABLE_SURFACE_UNAVAILABLE");
      const handle = mountedTable;
      tableHandle = handle;
      activeDisposers.push(() => {
        try {
          handle.destroy?.();
        } catch {}
      });
      const unsubscribe = handle.on?.("select", (payload) => handleSelection(payload, activationContext, expectedGeneration));
      if (unsubscribe)
        activeDisposers.push(unsubscribe);
    } catch {
      disposeActive();
    }
  };
  const applySettings = (value) => {
    const next = normalizeLorebookWorkspaceSettings(value);
    if (sameSettings2(current, next))
      return;
    current = next;
    if (!running)
      return;
    if (!current.enabled) {
      disposeActions();
      disposeHostWorkspaces();
      disposeActive();
      return;
    }
    disposeActive();
    installHostWorkspaces(context);
    installActions(context);
    activate();
  };
  const applyBookSelection = (value) => {
    const next = selectedBook(value);
    if (!next)
      return;
    const nextSettings = normalizeLorebookWorkspaceSettings({
      ...current,
      bookId: next.bookId,
      density: next.density ?? current.density
    });
    if (sameSettings2(current, nextSettings))
      return;
    const bookChanged = current.bookId !== nextSettings.bookId;
    current = nextSettings;
    settings?.set(LOREBOOK_WORKSPACE_SETTINGS_KEY, current).catch(() => {
      return;
    });
    if (!running)
      return;
    if (bookChanged) {
      disposeActive();
      if (current.enabled)
        activate();
      return;
    }
    updateSurfaceProps();
  };
  const loadSettings = async (settingsApi) => {
    const saved = await settingsApi.get(LOREBOOK_WORKSPACE_SETTINGS_KEY);
    return {
      saved,
      settings: saved === undefined ? defaultLorebookWorkspaceSettings() : normalizeLorebookWorkspaceSettings(saved)
    };
  };
  return {
    id: MODULE_ID5,
    async start(nextContext) {
      if (running || starting)
        return;
      if (!nextContext)
        throw new Error("LOREBOOK_WORKSPACE_CONTEXT_REQUIRED");
      starting = true;
      const startGeneration = ++lifecycleGeneration;
      context = nextContext;
      let settingsApi;
      try {
        settingsApi = requireSuiteSettings(nextContext);
        const loaded = await loadSettings(settingsApi);
        if (startGeneration !== lifecycleGeneration || context !== nextContext) {
          starting = false;
          return;
        }
        current = loaded.settings;
        if (!sameStoredSettings2(loaded.saved, current)) {
          await settingsApi.set(LOREBOOK_WORKSPACE_SETTINGS_KEY, current);
          if (startGeneration !== lifecycleGeneration || context !== nextContext) {
            starting = false;
            return;
          }
        }
      } catch (error) {
        if (startGeneration === lifecycleGeneration && context === nextContext) {
          starting = false;
          context = undefined;
        }
        throw error;
      }
      settings = settingsApi;
      running = true;
      starting = false;
      stopSettingsWatch = settingsApi.watch(LOREBOOK_WORKSPACE_SETTINGS_KEY, applySettings);
      stopBusListener = nextContext.bus?.on(BOOK_SELECTED_EVENT, applyBookSelection);
      if (current.enabled) {
        installHostWorkspaces(nextContext);
        installActions(nextContext);
        activate();
      }
    },
    stop() {
      if (!running && !starting && !context)
        return;
      running = false;
      starting = false;
      lifecycleGeneration += 1;
      disposeActions();
      disposeHostWorkspaces();
      stopSettingsWatch?.();
      stopSettingsWatch = undefined;
      stopBusListener?.();
      stopBusListener = undefined;
      disposeActive();
      settings = undefined;
      context = undefined;
    }
  };
}

// src/modules/homepage_library/types.ts
var HOMEPAGE_LIBRARY_MODULE_ID = "homepage_library";
var HOMEPAGE_LIBRARY_SETTINGS_KEY = buildSettingPath(HOMEPAGE_LIBRARY_MODULE_ID, "homepageLibrarySettings");
var HOMEPAGE_LIBRARY_ENABLED_KEY = buildSettingPath(HOMEPAGE_LIBRARY_MODULE_ID, "enabled");
var DEFAULT_HOMEPAGE_LIBRARY_SETTINGS = Object.freeze({
  ...defaultCharacterDisplaySettings(),
  enabled: true,
  showNameBackground: false,
  panelWidth: 420,
  panelImageHeight: 320,
  panelPinned: true,
  lastSelectedCharacterId: null
});
var SCOPE_VALUES = new Set(["mine", "shared"]);
var STRING_METADATA = new Set(["creator", "tags"]);
function isRecord9(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function integer(value, min, max, fallback) {
  if (typeof value !== "number" || !Number.isFinite(value))
    return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}
function stringOrNull(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}
function normalizeHomepageLibrarySettings(value) {
  const source = isRecord9(value) ? value : {};
  const display = normalizeCharacterDisplaySettings(source);
  const visibleMetadata = display.visibleMetadata.filter((item) => STRING_METADATA.has(item));
  return {
    enabled: display.enabled,
    thumbnailWidth: display.thumbnailWidth,
    thumbnailHeight: display.thumbnailHeight,
    density: display.density,
    footerMode: display.footerMode,
    visibleMetadata: [...visibleMetadata],
    tagRows: display.tagRows,
    viewMode: display.viewMode,
    defaultSort: display.defaultSort,
    defaultFilter: display.defaultFilter,
    maxVisibleTags: display.maxVisibleTags,
    showNameBackground: source.showNameBackground === true,
    panelWidth: integer(source.panelWidth, 360, 720, DEFAULT_HOMEPAGE_LIBRARY_SETTINGS.panelWidth),
    panelImageHeight: integer(source.panelImageHeight, 180, 560, DEFAULT_HOMEPAGE_LIBRARY_SETTINGS.panelImageHeight),
    panelPinned: source.panelPinned !== false,
    lastSelectedCharacterId: stringOrNull(source.lastSelectedCharacterId)
  };
}
function defaultHomepageLibrarySettings() {
  return normalizeHomepageLibrarySettings(DEFAULT_HOMEPAGE_LIBRARY_SETTINGS);
}
function sameHomepageLibrarySettings(left, right) {
  return left.enabled === right.enabled && left.thumbnailWidth === right.thumbnailWidth && left.thumbnailHeight === right.thumbnailHeight && left.density === right.density && left.footerMode === right.footerMode && left.tagRows === right.tagRows && left.viewMode === right.viewMode && left.defaultSort === right.defaultSort && left.defaultFilter === right.defaultFilter && left.maxVisibleTags === right.maxVisibleTags && left.showNameBackground === right.showNameBackground && left.panelWidth === right.panelWidth && left.panelImageHeight === right.panelImageHeight && left.panelPinned === right.panelPinned && left.lastSelectedCharacterId === right.lastSelectedCharacterId && left.visibleMetadata.length === right.visibleMetadata.length && left.visibleMetadata.every((item, index) => item === right.visibleMetadata[index]);
}

// src/modules/homepage_library/index.ts
var MODULE_ID6 = HOMEPAGE_LIBRARY_MODULE_ID;
var CORE_SETTINGS_KEY = "homepageCharacterLibrarySettings";
var LANDING_MOUNT_POINT = "landing_characters";
var SURFACE_ID = "homepage_character_library";
var STALE_ROOT_SELECTORS = [
  '[data-homepage-character-library-root="true"][data-spindle-ext-id="lumiverse_suite"]',
  '[data-homepage-library-root="true"][data-spindle-ext-id="lumiverse_suite"]'
];
function dispose(value) {
  if (typeof value === "function")
    return value;
  if (!value || typeof value !== "object")
    return () => {
      return;
    };
  const candidate = value;
  const action = [candidate.destroy, candidate.dispose, candidate.unsubscribe].find((item) => typeof item === "function");
  return action ? () => {
    try {
      action.call(value);
    } catch {}
  } : () => {
    return;
  };
}
function isUnknownCoreError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message === "CORE_SETTING_UNKNOWN" || message.startsWith("CORE_SETTING_UNKNOWN:");
}
function clearStaleRoots(anchor) {
  for (const selector of STALE_ROOT_SELECTORS) {
    for (const staleRoot of [...anchor.querySelectorAll(selector)])
      staleRoot.remove();
  }
}
function createHomepageLibraryModule() {
  let running = false;
  let starting = false;
  let context;
  let settingsApi;
  let current = defaultHomepageLibrarySettings();
  let root;
  let surface;
  let stopPrivateWatch = () => {
    return;
  };
  let stopCanonicalWatch = () => {
    return;
  };
  let privateFallback = false;
  let lifecycleGeneration = 0;
  const clearPresentation = () => {
    try {
      surface?.destroy();
    } catch {}
    surface = undefined;
    try {
      root?.remove();
    } catch {}
    root = undefined;
  };
  const mountPresentation = () => {
    if (!running || root || !context)
      return;
    const host = context.host;
    let anchor;
    try {
      anchor = requireScopedHostRoot(host.ui.mount(asMount(LANDING_MOUNT_POINT)), "HOMEPAGE_LIBRARY_MOUNT_UNAVAILABLE");
    } catch {
      return;
    }
    clearStaleRoots(anchor);
    if (!current.enabled)
      return;
    const mount = host.components.mountHostSurface;
    if (typeof mount !== "function")
      return;
    const doc = ownerDocumentOf(anchor);
    if (!doc)
      return;
    const nextRoot = doc.createElement("section");
    nextRoot.dataset.lumiverseModule = MODULE_ID6;
    nextRoot.dataset.homepageCharacterLibraryRoot = "true";
    nextRoot.setAttribute("data-spindle-ext-id", "lumiverse_suite");
    const installedUuid = readExtensionInstallationId(host);
    if (installedUuid) {
      nextRoot.setAttribute("data-spindle-extension-root", installedUuid);
      nextRoot.setAttribute("data-spindle-ext", installedUuid);
    }
    anchor.append(nextRoot);
    try {
      const handle = mount(nextRoot, SURFACE_ID, {});
      if (!handle) {
        nextRoot.remove();
        return;
      }
      surface = handle;
      root = nextRoot;
      nextRoot.dataset.homepageCharacterLibraryReady = "true";
    } catch (error) {
      nextRoot.remove();
      throw error;
    }
  };
  const applySettings = (value) => {
    const next = normalizeHomepageLibrarySettings(value);
    if (sameHomepageLibrarySettings(current, next))
      return;
    const enabledChanged = current.enabled !== next.enabled;
    current = next;
    if (running && enabledChanged) {
      clearPresentation();
      mountPresentation();
    }
  };
  const loadSettings = async (api) => {
    privateFallback = typeof api.core?.get !== "function";
    if (!privateFallback) {
      try {
        return normalizeHomepageLibrarySettings(api.core.get(CORE_SETTINGS_KEY));
      } catch (error) {
        if (!isUnknownCoreError(error))
          throw error;
        privateFallback = true;
      }
    }
    const saved = await api.get(HOMEPAGE_LIBRARY_SETTINGS_KEY);
    const normalized = normalizeHomepageLibrarySettings(saved);
    let needsPersist = saved === undefined;
    try {
      needsPersist ||= JSON.stringify(saved) !== JSON.stringify(normalized);
    } catch {
      needsPersist = true;
    }
    if (needsPersist)
      await api.set(HOMEPAGE_LIBRARY_SETTINGS_KEY, normalized);
    return normalized;
  };
  return {
    id: MODULE_ID6,
    async start(moduleContext) {
      if (running || starting || !moduleContext)
        return;
      starting = true;
      const startGeneration = ++lifecycleGeneration;
      context = moduleContext;
      settingsApi = requireSuiteSettings(moduleContext);
      const api = settingsApi;
      try {
        current = await loadSettings(api);
        if (startGeneration !== lifecycleGeneration || context !== moduleContext || !starting)
          return;
        running = true;
        starting = false;
        if (privateFallback) {
          stopPrivateWatch = dispose(api.watch(HOMEPAGE_LIBRARY_SETTINGS_KEY, (value) => {
            if (running)
              applySettings(value);
          }));
        } else {
          if (typeof api.core.watch !== "function")
            throw new Error("CORE_SETTINGS_WATCH_UNAVAILABLE");
          stopCanonicalWatch = dispose(api.core.watch(CORE_SETTINGS_KEY, (value) => {
            if (running)
              applySettings(value);
          }));
        }
        mountPresentation();
      } catch (error) {
        starting = false;
        running = false;
        stopCanonicalWatch();
        stopCanonicalWatch = () => {
          return;
        };
        stopPrivateWatch();
        stopPrivateWatch = () => {
          return;
        };
        clearPresentation();
        context = undefined;
        settingsApi = undefined;
        throw error;
      }
    },
    stop() {
      if (!running && !starting && !context)
        return;
      lifecycleGeneration += 1;
      running = false;
      starting = false;
      stopCanonicalWatch();
      stopCanonicalWatch = () => {
        return;
      };
      stopPrivateWatch();
      stopPrivateWatch = () => {
        return;
      };
      clearPresentation();
      context = undefined;
      settingsApi = undefined;
    }
  };
}

// src/frontend.ts
async function setup(ctx) {
  const disposeThemeBridge = installThemeBridge((css) => ctx.dom.addStyle(css), ctx);
  const suite = createSuite(ctx, [
    { module: createChatControlsModule(), enabled: true },
    { module: createQuickToolbarModule(ctx), enabled: true },
    { module: createLoreIndicatorModule(ctx), enabled: true },
    { module: createConnectionsPickerModule(), enabled: true },
    { module: createPortraitDockModule(), enabled: true },
    { module: createCharacterDisplayModule(), enabled: true },
    { module: createCharacterLibraryScopeModule(), enabled: true },
    { module: createLorebookTokenCountsModule(), enabled: true },
    { module: createLorebookWorkspaceModule(), enabled: true },
    { module: createHomepageLibraryModule(), enabled: true }
  ]);
  let teardownStarted = false;
  let disposeDrawerNavigation;
  let unregisterHostTeardown;
  const teardown = async () => {
    if (teardownStarted)
      return;
    teardownStarted = true;
    try {
      await suite.stop();
    } finally {
      try {
        unregisterHostTeardown?.();
      } finally {
        unregisterHostTeardown = undefined;
        try {
          disposeDrawerNavigation?.();
        } finally {
          disposeThemeBridge();
        }
      }
    }
  };
  const hostTeardown = () => teardown().catch((error) => {
    console.error("[Lumiverse Suite] Host teardown failed:", error);
  });
  try {
    disposeDrawerNavigation = installDrawerNavigation(ctx);
    await suite.start();
    unregisterHostTeardown = ctx.onTeardown?.(hostTeardown);
  } catch (error) {
    try {
      await teardown();
    } catch {}
    throw error;
  }
  return teardown;
}
export {
  setup
};
