const calls: { url: string; headers: any }[] = [];
jest.mock('@awesome-cordova-plugins/http/ngx', () => ({
  HTTP: class {
    setDataSerializer() {}
    async get(url: string, _p: any, headers: any) {
      calls.push({ url, headers });
      return { data: '{}', headers: {}, status: 200 };
    }
  },
}));

import { deviceConfig, DEFAULT_DEVICE_CONFIG, setDeviceParams } from '../src/device.config';
import { InstaService } from '../src/lib/client.service';
import { LoginService } from '../src/lib/login.service';

// the values the lib sent before the runtime configuration existed
const HEAD = {
  ua: 'Instagram 428.0.0.47.67 Android (34/14; 480dpi; 1344x2992; Google/google; Pixel 8 Pro; husky; husky; en_US; 961145276)',
  bloks: '7189b949425f9bf80ea8bd880cf5a3080b292d9b1c4b38a18d112f7c4b71e7a8',
  appId: '567067343352427',
  login: 'Instagram 100.1.0.29.135 Android',
};

const store: Record<string, string> = {};
(global as any).localStorage = {
  getItem: (k: string) => store[k] ?? null,
  setItem: (k: string, v: string) => { store[k] = v; },
};

beforeEach(() => {
  deviceConfig.reset();
  calls.length = 0;
  store.instaUserName = 'tester';
});

const headersOf = (svc: InstaService, extra?: any) => (svc as any).buildHeaders(extra);

describe('defaults', () => {
  it('equal the values of the previous release', () => {
    const h = headersOf(new InstaService());

    expect(h['User-Agent']).toBe(HEAD.ua);
    expect(h['X-Bloks-Version-Id']).toBe(HEAD.bloks);
    expect(h['x-ig-app-id']).toBe(HEAD.appId);
    expect(deviceConfig.get().loginUserAgent).toBe(HEAD.login);
    expect(new LoginService({ storage: { getItem: () => null, setItem: () => {} } }).userAgent()).toBe(HEAD.ua);
  });

  it('are not changed by an override after reset', () => {
    setDeviceParams({ userAgent: 'test-ua' });
    deviceConfig.reset();

    expect(deviceConfig.get()).toEqual(DEFAULT_DEVICE_CONFIG);
  });
});

describe('setDeviceParams', () => {
  it('overrides user agent, bloks id and app id for client headers', () => {
    setDeviceParams({ userAgent: 'test-ua', bloksVersioningId: 'test-bloks', xIgAppId: 'test-app' });
    const h = headersOf(new InstaService(), { extra: 'x' });

    expect(h['User-Agent']).toBe('test-ua');
    expect(h['X-Bloks-Version-Id']).toBe('test-bloks');
    expect(h['x-ig-app-id']).toBe('test-app');
    expect(h.extra).toBe('x');
  });

  it('builds the user agent from version and device strings', () => {
    setDeviceParams({
      version: '1.2.3', defaultAppVersionCode: '77', defaultModel: 'M', defaultCodeName: 'c',
      defaultManufacturer: 'Mfr', defaultAndroidVersion: 30, defaultAndroidRelease: '11',
      defaultScreenDpi: '320dpi', defaultResolution: '720x1280',
    });

    expect(deviceConfig.get().userAgent).toBe('Instagram 1.2.3 Android (30/11; 320dpi; 720x1280; Mfr; M; c; c; en_US; 77)');
  });

  it('ignores empty values', () => {
    setDeviceParams({ version: '', bloksVersioningId: '', userAgent: '' });

    expect(deviceConfig.get()).toEqual(DEFAULT_DEVICE_CONFIG);
  });

  it('InstaService.setDeviceParams reaches the login service too', () => {
    const svc = new InstaService();
    svc.setDeviceParams({ userAgent: 'test-ua' });

    expect(svc.loginService.userAgent()).toBe('test-ua');
    expect(headersOf(svc)['User-Agent']).toBe('test-ua');
  });

  it('LoginService.setDeviceParams stays per instance', () => {
    const storage = { getItem: () => null, setItem: () => {} };
    const a = new LoginService({ storage });
    const b = new LoginService({ storage });
    a.setDeviceParams({ version: '9.9.9' });

    expect(a.userAgent()).toContain('Instagram 9.9.9 Android');
    expect(b.userAgent()).toBe(HEAD.ua);
  });

  it('a global override applies to login services without their own override', () => {
    const l = new LoginService({ storage: { getItem: () => null, setItem: () => {} } });
    setDeviceParams({ userAgent: 'test-ua' });

    expect(l.userAgent()).toBe('test-ua');
  });
});

describe('analytics ping', () => {
  it('is gone: an API call with optParams only sends the Instagram request', async () => {
    const svc = new InstaService('', 'https://backend.test');
    await (svc as any).fetchAPI('https://i.example', '/x', {}, { b: 'name', type: 'p' });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://i.example/x');
  });
});
