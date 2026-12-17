// One runtime configuration for everything that identifies the client towards Instagram (user agent, app version,
// Bloks version id, x-ig-app-id, device strings). The defaults are the values this lib always sent; an app can replace
// them at runtime (e.g. with values from its own backend) via setDeviceParams(), so they need no lib release.

export interface DeviceParams {
  version?: string;
  defaultCodeName?: string;
  defaultChipset?: string;
  defaultManufacturer?: string;
  defaultModel?: string;
  defaultAndroidVersion?: string | number;
  defaultAndroidRelease?: string | number;
  defaultScreenDpi?: string;
  defaultResolution?: string;
  defaultAppVersionCode?: string;
  bloksVersioningId?: string;
  /** full Android user agent; wins over the one built from version and device strings */
  userAgent?: string;
  /** x-ig-app-id header */
  xIgAppId?: string;
}

export interface DeviceConfig {
  userAgent: string;
  appVersion: string;
  appVersionCode: string;
  bloksVersionId: string;
  appId: string;
  codeName: string;
  manufacturer: string;
  model: string;
  androidVersion: string;
  androidRelease: string;
  screenDpi: string;
  resolution: string;
  /** user agent of the legacy cookie login (getCookie) */
  loginUserAgent: string;
}

export const DEFAULT_DEVICE_CONFIG: Readonly<DeviceConfig> = Object.freeze({
  userAgent: 'Instagram 428.0.0.47.67 Android (34/14; 480dpi; 1344x2992; Google/google; Pixel 8 Pro; husky; husky; en_US; 961145276)',
  appVersion: '428.0.0.47.67',
  appVersionCode: '961145276',
  bloksVersionId: '7189b949425f9bf80ea8bd880cf5a3080b292d9b1c4b38a18d112f7c4b71e7a8',
  appId: '567067343352427',
  codeName: 'husky',
  manufacturer: 'Google/google',
  model: 'Pixel 8 Pro',
  androidVersion: '34',
  androidRelease: '14',
  screenDpi: '480dpi',
  resolution: '1344x2992',
  loginUserAgent: 'Instagram 100.1.0.29.135 Android',
});

export function buildAndroidUserAgent(c: DeviceConfig): string {
  return (
    `Instagram ${c.appVersion} Android ` +
    `(${c.androidVersion}/${c.androidRelease}; ${c.screenDpi}; ${c.resolution}; ${c.manufacturer}; ` +
    `${c.model}; ${c.codeName}; ${c.codeName}; en_US; ${c.appVersionCode})`
  );
}

/** applies the given params on top of a base config; empty values are ignored. A user agent is only rebuilt when a version or userAgent is given. */
export function mergeDeviceParams(base: DeviceConfig, p: DeviceParams): DeviceConfig {
  const next: DeviceConfig = { ...base };
  if (p.defaultCodeName) next.codeName = p.defaultCodeName;
  if (p.defaultManufacturer) next.manufacturer = p.defaultManufacturer;
  if (p.defaultModel) next.model = p.defaultModel;
  if (p.defaultAndroidVersion) next.androidVersion = String(p.defaultAndroidVersion);
  if (p.defaultAndroidRelease) next.androidRelease = String(p.defaultAndroidRelease);
  if (p.defaultScreenDpi) next.screenDpi = p.defaultScreenDpi;
  if (p.defaultResolution) next.resolution = p.defaultResolution;
  if (p.defaultAppVersionCode) next.appVersionCode = p.defaultAppVersionCode;
  if (p.bloksVersioningId) next.bloksVersionId = p.bloksVersioningId;
  if (p.xIgAppId) next.appId = p.xIgAppId;
  if (p.version) next.appVersion = p.version;
  if (p.userAgent) {
    next.userAgent = p.userAgent;
  } else if (p.version) {
    next.userAgent = buildAndroidUserAgent(next);
  }
  return next;
}

let current: DeviceConfig = { ...DEFAULT_DEVICE_CONFIG };

export const deviceConfig = {
  get(): Readonly<DeviceConfig> {
    return current;
  },
  set(p: DeviceParams): void {
    current = mergeDeviceParams(current, p);
  },
  reset(): void {
    current = { ...DEFAULT_DEVICE_CONFIG };
  },
};

/** module-wide: all InstaService / LoginService / getCookie calls use these values from now on */
export function setDeviceParams(p: DeviceParams): void {
  deviceConfig.set(p);
}
