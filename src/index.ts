import { getCookies } from './lib/handler';

export function getCookie(username: string, password: string, withLoginData: boolean = false) {
  return getCookies(username, password, withLoginData);
}

export { InstaService } from './lib/client.service';
export { LoginService } from './lib/login.service';
export type { LoginServiceConfig, StorageLike } from './lib/login.service';
export { BloksLoginService, sessionHeaders, detectTwoFactorMethods } from './lib/login.bloks';
export type { BloksLoginResult, BloksDeviceParams, TwoFactorMethod } from './lib/login.bloks';
export { InstaLoginError, classifyLoginResponse, InstaActionError, classifyActionError } from './lib/errors';
export type { InstaLoginErrorCode, InstaActionErrorCode } from './lib/errors';
export { ParserService } from './lib/parser.service';
export type { HighlightSummary, MyProfile, MediaVariant, SimpleMedia } from './types';
export { setDeviceParams } from './device.config';
export type { DeviceParams } from './device.config';
