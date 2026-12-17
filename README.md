# [ionic-insta-api-wrapper: Ionic](https://github.com/appit-online/ionic-insta-api-wrapper)

A lightweight library to **fetch Instagram Stories, Reels, Highlights, user details, profiles, posts...**, including login and cookie handling — built for use in **Ionic** and **Cordova** environments with native HTTP support.

---

## Features

- Login via **Instagram Bloks CAA** protocol directly from the user's device (user's IP — no server IP exposure)
- Full **2FA support** — TOTP, SMS, and airwave (push notification) accounts
- Follow and Like via Instagram Private API
- Fetch Stories, Highlights, Tray, User Profiles, Posts by URL/shortcode/mediaId
- Session persistence via `localStorage`
- Optional device parameter override via `setDeviceParams()` for consistent headers

---

**Table of contents:**

* [Installation](#installation)
* [Login](#login)
* [API Usage](#api-usage)
* [License](#license)

## Installation

```bash
npm install ionic-insta-api-wrapper

ionic cordova plugin add cordova-plugin-advanced-http
```

## Login

### Default (Bloks CAA → Backend fallback)

```typescript
import { LoginService } from 'ionic-insta-api-wrapper';

const loginService = new LoginService({
  backendUrl: 'https://your-backend.example.com'
});

// Login — tries Bloks CAA first (user's IP), falls back to backend
const result = await loginService.login(username, password);

if (result.twoFactorRequired) {
  // Prompt user for code, then:
  const verified = await loginService.login2FA(password, code, '', username);
}
```

`twoFactorLegacyFallback` (default `true`): when `verify2FA` does not recognise the answer it falls back to the older flow with up to three more verify calls using the same code. Pass `false` to send exactly one verify call; an unrecognised answer is then the error `unknown`.

All Instagram traffic goes directly from the user's device — the backend is never used as a login proxy. To sync device parameters with your backend, call `loginService.setDeviceParams(...)` before login.

## API Usage

```typescript
import { InstaService } from 'ionic-insta-api-wrapper';

const igService = new InstaService();
```

All API methods accept an optional `headers` parameter for auth. The lib uses Android headers by default — you only need to pass the session-specific auth headers:

```typescript
const authHeaders = {
  'Authorization': session.headers['ig-set-authorization'],
  'Ig-U-Ds-User-Id': session.headers['ig-set-ig-u-ds-user-id'],
  'Ig-U-Rur': session.headers['ig-set-ig-u-rur'],
  'X-Ig-Www-Claim': session.headers['x-ig-set-www-claim'],
};
```

### Stories

```typescript
// Tray (all stories of followed accounts)
const tray = await igService.fetchTrayStories(authHeaders);

// Stories of a specific user
const stories = await igService.getStories('someuser', true, authHeaders);

// Highlights
const highlights = await igService.getHighlights('someuser', authHeaders);
```

### User Info

```typescript
const uid = await igService.getUIdByUsername('someuser', authHeaders);
const profile = await igService.getUserDetails('someuser', authHeaders);  // web/GraphQL
const profileV1 = await igService.getUserInfoV1('someuser', authHeaders); // V1 Private API (use with Bloks auth)
```

### Posts

```typescript
// By profile (paginated)
const posts = await igService.fetchUserProfilePosts('someuser', '', authHeaders);
// Next page:
const more = await igService.fetchUserProfilePosts('someuser', posts.next_max_id, authHeaders);

// By user ID
const posts2 = await igService.fetchUserPostsByUserId('123456789', '', authHeaders);

// By URL
const post = await igService.fetchContentByUrl('https://www.instagram.com/p/ABC123/', authHeaders);

// By shortcode
const post2 = await igService.fetchContentByShortCode('ABC123', authHeaders);

// By media ID
const post3 = await igService.fetchContentByMediaId('369174122649_457051784', authHeaders);
```

### Follow & Like

```typescript
const followed = await igService.follow('usernameOrId', authHeaders);
// { following: true, ... }

const liked = await igService.like('shortCode', authHeaders);
// { status: "ok" }
```

### Device Parameters

The lib has built-in device defaults for all calls. Apps should replace them at runtime with values from their own backend, so they can be rotated without a lib release. One call sets them for `InstaService`, the Bloks login and `getCookie`:

```typescript
import { setDeviceParams } from 'ionic-insta-api-wrapper';

setDeviceParams(valuesFromYourBackend); // module-wide, call before login / API calls
// or: instaService.setDeviceParams(valuesFromYourBackend);  (also configures its LoginService)
// loginService.setDeviceParams(...) still works and only affects that login service
```

Format of the values (all optional; `userAgent` wins over the user agent built from `version` and the device strings):

```json
{
  "version": "<app version>",
  "defaultCodeName": "<code name>",
  "defaultManufacturer": "<manufacturer>",
  "defaultModel": "<model>",
  "defaultAndroidVersion": "<sdk int>",
  "defaultAndroidRelease": "<release>",
  "defaultScreenDpi": "<dpi>",
  "defaultResolution": "<width>x<height>",
  "defaultAppVersionCode": "<version code>",
  "bloksVersioningId": "<bloks version id>",
  "userAgent": "<full user agent>",
  "xIgAppId": "<x-ig-app-id>"
}
```

## License

Apache Version 2.0

See [LICENSE](https://github.com/appit-online/ionic-insta-api-wrapper/blob/master/LICENSE)
