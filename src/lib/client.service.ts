import { config } from '../config';
import { DeviceParams, deviceConfig, setDeviceParams as setGlobalDeviceParams } from '../device.config';
import { HTTP } from '@awesome-cordova-plugins/http/ngx';
import { ParserService } from './parser.service';
import {
  FriendResp,
  Friendship,
  Graphql,
  HighlightSummary,
  IPostModels,
  IRawBody,
  ItemStories,
  LikeResponse,
  MediaType,
  MyProfile,
  MediaUrls,
  ProductType,
  StoriesGraphQL,
  StoryUser,
  UserGraphQL,
  UserGraphQlV2,
} from '../types';
import { getPostType, shortcodeFormatter, shortcodeToMediaID } from '../utils';
import { LoginService } from './login.service';
import { classifyActionError, InstaActionError } from './errors';

export class InstaService {
  loginService: LoginService;

  /**
   * @param cookie        Optional session cookie for direct Instagram API calls.
   * @param backendUrl    Backend URL for the login (verify).
   *                      Defaults to 'https://reelsaver.appit-online.de' for backward compat.
   *                      Set to 'https://instalytics.appit-online.de' for the instlytics backend.
   * @param loginCfg      Full LoginServiceConfig — if provided, backendUrl is ignored.
   */
  constructor(
    private cookie: string = '',
    backendUrl: string = 'https://reelsaver.appit-online.de',
    loginCfg?: import('./login.service').LoginServiceConfig
  ) {
    this.cookie = cookie;
    this.loginService = new LoginService(loginCfg ?? { backendUrl });
  }

  /**
   * Replaces the device values (user agent, app version, Bloks version id, x-ig-app-id, device strings) for this
   * module: InstaService, LoginService/Bloks login and getCookie all use them from now on.
   */
  public setDeviceParams(p: DeviceParams): void {
    setGlobalDeviceParams(p);
    this.loginService.setDeviceParams(p);
  }

  /**
   * fetches stories metadata
   * @param {string} username username target to fetch the highlights, also work with private profile if you use cookie \w your account that follows target account
   * @param headers - request headers
   * @returns
   */
  public async getHighlights(username: string, headers: { [key: string]: string } = {}) {
    const userID = await this.getUIdByUsername(username, headers);
    const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/highlights/${userID}/highlights_tray/`,
        {headers},
        {b: username, type: "h"}
    );

    return res?.data || {};
  }

  /**
   * the highlights of a profile as a simple list (cover, title, count); open one with getHighlightItems()
   * @param usernameOrId username, or the numeric user id
   */
  public async getHighlightsTray(usernameOrId: string, headers: { [key: string]: string } = {}): Promise<HighlightSummary[]> {
    const userID = /^\d+$/.test(usernameOrId) ? usernameOrId : await this.getUIdByUsername(usernameOrId, headers);
    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/highlights/${userID}/highlights_tray/`,
      {headers},
    );

    return new ParserService().parseHighlightsTray(res?.data);
  }

  /**
   * the stories inside a highlight
   * @param highlightId the id from getHighlightsTray(), with or without the "highlight:" prefix
   */
  public async getHighlightItems(highlightId: string, headers: { [key: string]: string } = {}) {
    const id = highlightId.startsWith('highlight:') ? highlightId : `highlight:${highlightId}`;
    const reels = await this.getReelsMedia([id], headers);

    return reels[id] ?? { id, title: '', username: '', media: [] as ItemStories[] };
  }

  /**
   * stories of several reels in one request (user ids or "highlight:<id>")
   */
  public async getReelsMedia(reelIds: string[], headers: { [key: string]: string } = {}) {
    const ids = reelIds.filter(Boolean);
    if (!ids.length) {
      return {};
    }
    const query = ids.map(id => `reel_ids=${encodeURIComponent(id)}`).join('&');
    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/feed/reels_media/?${query}`,
      {headers},
    );

    return new ParserService().parseReelsMedia(res?.data);
  }

  /**
   * fetches stories metadata
   * @param {string} username username target to fetch the stories, also work with private profile if you use cookie \w your account that follows target account
   * @param {boolean} exportDetails instagram response body
   * @param headers - request headers
   * @returns
   */
  public async getStories(username: string, exportDetails: boolean = false, headers: { [key: string]: string } = {}) {
    const parserService = new ParserService();

    const userID = await this.getUIdByUsername(username, headers);
    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/feed/user/${userID}/reel_media/`,
        {headers},
        {b: username, type: "s"}
    );
    const graphql: StoriesGraphQL = res?.data;
    const isFollowing = typeof graphql.user?.friendship_status !== 'undefined';

    if (!isFollowing && graphql.user.is_private) {
      throw new Error('private profile');
    }

    const response: any = {
      id: graphql.id,
      username: graphql.user.username,
      name: graphql.user.full_name,
      profilePicture: graphql.user.profile_pic_url,
      stories_count: graphql.media_count,
      media: graphql.items.length === 0 ? [] : parserService.parseStories(graphql),
    };

    if (exportDetails) {
      response.graphql = graphql;
    }

    return response;
  }

  /**
   * the stories of a user id; `own` skips the private-profile check (your own stories carry no friendship status)
   */
  public async getStoriesByUserId(userID: string, exportDetails: boolean = false, headers: { [key: string]: string } = {}, own: boolean = false) {
    const parserService = new ParserService();

    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/feed/user/${userID}/reel_media/`,
        {headers},
    );
    const graphql: StoriesGraphQL = res?.data;
    const isFollowing = typeof graphql.user?.friendship_status !== 'undefined';

    if (!own && !isFollowing && graphql.user.is_private) {
      throw new Error('private profile');
    }

    const response: any = {
      id: graphql.id,
      username: graphql.user.username,
      name: graphql.user.full_name,
      profilePicture: graphql.user.profile_pic_url,
      stories_count: graphql.media_count,
      media: graphql.items.length === 0 ? [] : parserService.parseStories(graphql),
    };

    if (exportDetails) {
      response.graphql = graphql;
    }

    return response;
  }

  /** your own stories (the ones that are online now) */
  public async getMyStories(userId: string, headers: { [key: string]: string } = {}) {
    return this.getStoriesByUserId(userId, false, headers, true);
  }

  /**
   * your own profile: name, picture, counts
   * @param userId the id the login returned (BloksLoginResult.userId)
   */
  public async getMyProfile(userId: string, headers: { [key: string]: string } = {}): Promise<MyProfile> {
    const user = await this.getUserInfoV1(userId, headers);

    return new ParserService().parseProfile(user);
  }

  /** your own reels (or any user id's), 12 per page; continue with the returned next_max_id */
  public async fetchUserReelsByUserId(userId: string, maxId: string = '', headers: { [key: string]: string } = {}): Promise<any> {
    const data: Record<string, string> = { target_user_id: userId, page_size: '12', include_feed_video: 'true' };
    if (maxId) data['max_id'] = maxId;

    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/clips/user/`,
      {headers, method: 'POST', data},
    );
    const items: any[] = Array.isArray(res?.data?.items) ? res.data.items : [];
    const parserSvc = new ParserService();

    return {
      more_available: Boolean(res?.data?.paging_info?.more_available),
      next_max_id: res?.data?.paging_info?.max_id || '',
      media: parserSvc.parseInstagramFeedItems(items.map(i => i?.media ?? i)),
    };
  }

  /**
   * get user id by username
   * @param username
   * @param headers
   * @returns
   */
  public async getUIdByUsername (username: string, headers: { [key: string]: string } = {}): Promise<string>{
    // Try V1 search first (works with Android/Bloks tokens, no rate-limit issues)
    try {
      const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/users/search/`,
        {headers, params: { q: username, count: '1' }},
      );
      const users = res?.data?.users;
      if (Array.isArray(users)) {
        const exact = users.find((u: any) => u.username?.toLowerCase() === username.toLowerCase());
        if (exact?.pk) return String(exact.pk);
        if (users[0]?.pk) return String(users[0].pk);
      }
    } catch (_) {}

    // Fallback to web_profile_info
    const res = await this.getUserDetails(username, headers);
    return res?.id as string;
  }

  /**
   * hmmm..?
   * @param username
   * @param headers
   * @returns
   */
  public async getUserDetails(username: string, headers: { [key: string]: string } = {}) {
    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/users/web_profile_info/?username=${username}`,
        {headers},
        {b: username, type: "p"}
    );
    const graphql: Graphql = res?.data;
    return graphql.data?.user as UserGraphQlV2;
  }

  /**
   * V1 Private API user info by user ID — works with Android/Bloks auth tokens.
   * Use this instead of getUserDetails when logged in via Bloks CAA.
   */
  public async getUserInfoV1(userId: string, headers: { [key: string]: string } = {}): Promise<any> {
    const res = await this.fetchAPI(
      config.instagram_api_v1,
      `/users/${userId}/info/`,
      {headers, method: 'GET', params: { is_prefetch: 'false', entry_point: 'self_profile', from_module: 'self_profile' }},
    );
    return res?.data?.user ?? {};
  }


  /**
   * fetch profile by username. including email, phone number and posts
   * @param {username} username
   * @param maxId
   * @param headers
   * @returns
   */
  public async fetchUserProfilePosts(username: string, maxId: string = '', headers: { [key: string]: string } = {}): Promise<any> {
    const userID = await this.getUIdByUsername(username, headers);
    const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/feed/user/${userID}/?max_id=${maxId}`,
        {headers},
        {b: username, type: "p"}
    );
    const graphql: UserGraphQL = res?.data;
    const parserSvc = new ParserService();

    return {
      id: graphql.user.pk,
      username: graphql.user.username,
      name: graphql.user.full_name,
      is_private: graphql.user.is_private,
      is_verified: graphql.user.is_verified,
      profile_pic_url: graphql.user.profile_pic_url,
      more_available: graphql.more_available,
      next_max_id: graphql.next_max_id,
      media: parserSvc.parseInstagramFeedItems(graphql.items)
    }
  }

  /**
   * fetch profile by id. including email, phone number and posts
   * @param {string} userID
   * @param maxId
   * @param headers
   * @returns
   */
  public async fetchUserPostsByUserId(userID: string, maxId: string = '', headers: { [key: string]: string } = {}): Promise<any> {
    const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/feed/user/${userID}/?max_id=${maxId}`,
        {headers},
        {b: userID, type: "p"}
    );
    const graphql: UserGraphQL = res?.data;
    const parserSvc = new ParserService();

    return {
      id: graphql.user.pk,
      username: graphql.user.username,
      name: graphql.user.full_name,
      is_private: graphql.user.is_private,
      is_verified: graphql.user.is_verified,
      profile_pic_url: graphql.user.profile_pic_url,
      more_available: graphql.more_available,
      next_max_id: graphql.next_max_id,
      media: parserSvc.parseInstagramFeedItems(graphql.items)
    }
  }


  /**
   * fetches post, reel,.. by url
   * @param url
   * @param {string} headers @optional - required for token authentication
   * @returns
   */
  public async fetchContentByUrl(url: string, headers: { [key: string]: string } = {}): Promise<IPostModels> {
    const post = shortcodeFormatter(url);
    const metadata = await this.fetchByMediaId(post.media_id, headers)

    const item = metadata?.items?.[0];

    if (!item || !item.user) { // @ts-ignore
      return {};
    }

    return {
      username: item.user?.username || '',
      name: item.user?.full_name || '',
      postType: getPostType(item.product_type),
      media_id: item.id || '',
      shortcode: item.code || '',
      createdAt: item.taken_at || 0,
      likes: item.like_count ?? 0,
      caption: item.caption?.text || '',
      media_count: item.product_type === ProductType.CAROUSEL ? item.carousel_media_count ?? 0 : 1,
      comment_count: item.comment_count ?? 0,
      video_duration: item.video_duration ?? 0,
      music: item.clips_metadata ?? {}, // oder {} wenn Struktur erwartet wird
      media: this._formatSidecar(metadata) ?? [],
    };

  }

  /**
   * fetches post, reel,.. by url
   * @param shortCode
   * @param {string} headers @optional - required for token authentication
   * @returns
   */
  public async fetchContentByShortCode(shortCode: string, headers: { [key: string]: string } = {}): Promise<IPostModels> {
    const mediaId = shortcodeToMediaID(shortCode);
    const metadata = await this.fetchByMediaId(mediaId, headers)

    const item = metadata?.items?.[0];

    if (!item || !item.user) { // @ts-ignore
      return {};
    } // Oder {} oder Error-Throw, je nach Anwendungsfall

    return {
      username: item.user.username || '',
      name: item.user.full_name || '',
      postType: getPostType(item.product_type),
      media_id: item.id || '',
      shortcode: item.code || '',
      createdAt: item.taken_at || 0,
      likes: item.like_count ?? 0,
      caption: item.caption?.text || '',
      media_count: item.product_type === ProductType.CAROUSEL
          ? item.carousel_media_count ?? 0
          : 1,
      comment_count: item.comment_count ?? 0,
      video_duration: item.video_duration ?? 0,
      music: item.clips_metadata ?? {},
      media: this._formatSidecar(metadata) ?? [],
    };
  }

  /**
   * fetches post, reel,.. by mediaId
   * @param mediaId
   * @param {string} headers @optional - required for token authentication
   * @returns
   */
  private async fetchByMediaId (mediaId: string | number, headers: { [key: string]: string } = {}): Promise<IRawBody> {
    try {
      const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/media/${mediaId.toString()}/info/`,
          {headers},
      )

      return res?.data
    } catch (error) {
      throw error
    }
  }

  /**
   * fetches post, reel,.. by mediaId
   * @param mediaId
   * @param {string} headers @optional - required for token authentication
   * @returns
   */
  public async fetchContentByMediaId (mediaId: string | number, headers: { [key: string]: string } = {}): Promise<any> {
    try {
      const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/media/${mediaId.toString()}/info/`,
        {headers},
      )

      const items = res?.data?.items || [];
      const parserSvc = new ParserService();
      const itemsWithExtras = parserSvc.parseInstagramFeedItems(items);

      const item = res?.data?.items?.[0];

      if (!item || !item.user) { // @ts-ignore
        return {};
      }

      return {
        username: item.user.username || '',
        name: item.user.full_name || '',
        postType: getPostType(item.product_type),
        media_id: item.id || '',
        shortcode: item.code || '',
        createdAt: item.taken_at || 0,
        media: itemsWithExtras,
      };
    } catch (error) {
      throw error
    }
  }


  private _formatSidecar(data: IRawBody): MediaUrls[] {
    const gql = data.items?.[0];
    const urls: MediaUrls[] = [];

    if (!gql) return urls;
    const parserSvc = new ParserService();

    if (gql.product_type === ProductType.CAROUSEL) {
      gql.carousel_media?.forEach((v) => {
        const img = parserSvc.safeCandidate(v);
        const vid = parserSvc.safeVideo(v);

        urls.push({
          id: v.id || '',
          thumbnail: img.url || '',
          url: v.media_type === MediaType.IMAGE ? img.url || '' : vid.url || '',
          type: v.media_type === MediaType.IMAGE ? 'image' : 'video',
          dimensions: {
            height: v.media_type === MediaType.IMAGE ? img.height || 0 : vid.height || 0,
            width: v.media_type === MediaType.IMAGE ? img.width || 0 : vid.width || 0
          },
          candidates: parserSvc.candidatesOf(v),
          variants: parserSvc.videoVariantsOf(v),
        });
      });

    } else if ([ProductType.REEL, ProductType.TV, ProductType.SINGLE].includes(gql.product_type as ProductType)) {
      const img = parserSvc.safeCandidate(gql);
      const vid = parserSvc.safeVideo(gql);

      urls.push({
        id: gql.id || '',
        thumbnail: img.url || '',
        url: gql.media_type === MediaType.IMAGE ? img.url || '' : vid.url || '',
        type: gql.media_type === MediaType.IMAGE ? 'image' : 'video',
        dimensions: {
          height: gql.media_type === MediaType.IMAGE ? img.height || 0 : vid.height || 0,
          width: gql.media_type === MediaType.IMAGE ? img.width || 0 : vid.width || 0
        },
        candidates: parserSvc.candidatesOf(gql),
        variants: parserSvc.videoVariantsOf(gql),
      });
    }

    return urls;
  }


  /**
   * fetches tray stories
   * @param headers
   * @returns
   */
  public async fetchTrayStories(headers: { [key: string]: string } = {}) {
    try{
      const params = {
        "supported_capabilities_new": `[{"name":"SUPPORTED_SDK_VERSIONS","value":"100.0,101.0,102.0,103.0,104.0,105.0,106.0,107.0,108.0,109.0,110.0,111.0,112.0,113.0,114.0,115.0,116.0,117.0"},{"name":"FACE_TRACKER_VERSION","value":"14"},{"name":"segmentation","value":"segmentation_enabled"},{"name":"COMPRESSION","value":"ETC2_COMPRESSION"},{"name":"world_tracker","value":"world_tracker_enabled"},{"name":"gyroscope","value":"gyroscope_enabled"}]`,
        "reason":                     "cold_start_fetch"
      }
      const res = await this.fetchAPI(
        config.instagram_api_v1,
        `/feed/reels_tray/`,
        {params, headers}
      );

      const tray = res?.data?.tray;

      if (!Array.isArray(tray)) {
        console.warn('Tray data is missing or not an array');
        return [];
      }

      const mappedStories: StoryUser[] = tray
        .filter(story => story?.user) // sicherstellen, dass "user" existiert
        .map((story: any): StoryUser => ({
          id: story.id?.toString() || '',
          full_name: story.user?.full_name || '',
          username: story.user?.username || '',
          story_duration_secs: Number(story.story_duration_secs || 0),
          media_count: Number(story.media_count || 0),
          has_video: Boolean(story.has_video),
          profile_pic_url: story.user?.profile_pic_url || '',
          is_verified: Boolean(story.user?.is_verified),
          is_private: Boolean(story.user?.is_private)
        }));

      return mappedStories;
    } catch (error) {
      throw error
    }
  }

  public async follow(usernameOrId: string, headers: { [key: string]: string } = {}): Promise<Friendship> {
    try {
      let resolvedUserId: string;

      // Prüfen ob direkt eine userId übergeben wurde (besteht nur aus Ziffern)
      if (/^\d+$/.test(usernameOrId)) {
        resolvedUserId = usernameOrId;
      } else {
        // sonst als username behandeln und ID auflösen
        resolvedUserId = await this.getUIdByUsername(usernameOrId, headers);
      }

      // 2. Try to get _uid from localStorage, fallback to instaUserName -> getUIdByUsername
      let storedId = localStorage.getItem("instaUserId");
      if (!storedId) {
        const localName = localStorage.getItem("instaUserName");
        if (localName) {
          storedId = await this.getUIdByUsername(localName);
          if (storedId) {
            localStorage.setItem("instaUserId", storedId);
          }
        }
      }
      if (!storedId) {
        throw new Error("❌ instaUserId not found and could not be resolved");
      }

      const data = {
        user_id: resolvedUserId,
        radio_type: "wifi-none",
        _uid: storedId,
        device_id: this.loginService.deviceId,
        _uuid: this.loginService.uuid,
      };

      const signed = this.loginService.generateSignature(JSON.stringify(data));

      const endpoint = `/friendships/create/${resolvedUserId}/`;

      const res = await this.fetchAPI(
        config.instagram_api_v1,
        endpoint,
        {
          headers,
          method: "POST",
          data: signed,
        }
      );

      const body: FriendResp = res.data;

      if (!body || body.status !== "ok") {
        throw new Error(`❌ Follow failed: ${JSON.stringify(body)}`);
      }

      return body.friendship_status;
    } catch (err) {
      console.error("❌ Error in follow():", err);
      throw err;
    }
  }

  public async like(
    shortCode: string,
    headers: { [key: string]: string } = {}
  ): Promise<LikeResponse> {
    try {
      const mediaId = shortcodeToMediaID(shortCode)

      // Eigene Account-ID holen
      let storedId = localStorage.getItem("instaUserId");
      if (!storedId) {
        const localName = localStorage.getItem("instaUserName");
        if (localName) {
          storedId = await this.getUIdByUsername(localName, headers);
          if (storedId) {
            localStorage.setItem("instaUserId", storedId);
          }
        }
      }
      if (!storedId) {
        throw new Error("❌ instaUserId not found and could not be resolved");
      }

      // Query zusammenbauen
      const query: Record<string, string> = {
        container_module: "feed_timeline",
        nav_chain: "",
        _uid: storedId,
        _uuid: this.loginService.uuid,
        radio_type: "wifi-none",
        is_carousel_bumped_post: "false",
        delivery_class: "organic",
      };

      // Signatur erzeugen
      const signed = this.loginService.generateSignature(JSON.stringify(query), { d: "0" });

      // API call
      const endpoint = `/media/${mediaId}/like/`;
      const res = await this.fetchAPI(
        config.instagram_api_v1,
        endpoint, {
        method: "POST",
        data: signed,
        headers,
      });

      const body: LikeResponse = res.data;
      if (!body || body.status !== "ok") {
        throw new Error(`❌ Like failed: ${JSON.stringify(body)}`);
      }

      return body;
    } catch (err) {
      console.error("❌ Error in like():", err);
      throw err;
    }
  }

  /**
   * Follow a profile with typed errors (InstaActionError). Does not change follow(); the own user id can be passed so
   * the call does not depend on localStorage.
   * @param usernameOrId username, or numeric user id
   * @param ownUserId    id of the signed-in account (default: the one the login stored)
   */
  public async followUser(usernameOrId: string, headers: { [key: string]: string } = {}, ownUserId: string = ''): Promise<Friendship> {
    try {
      const targetId = /^\d+$/.test(usernameOrId) ? usernameOrId : await this.getUIdByUsername(usernameOrId, headers);
      const uid = ownUserId || localStorage.getItem('instaUserId') || '';
      if (!uid) {
        throw new InstaActionError('login_required', 'own user id unknown');
      }

      const signed = this.loginService.generateSignature(JSON.stringify({
        user_id: targetId,
        radio_type: 'wifi-none',
        _uid: uid,
        device_id: this.loginService.deviceId,
        _uuid: this.loginService.uuid,
      }));
      const res = await this.fetchAPI(config.instagram_api_v1, `/friendships/create/${targetId}/`, {headers, method: 'POST', data: signed});
      const body: FriendResp = res?.data;
      if (!body || body.status !== 'ok') {
        throw new InstaActionError(classifyActionError({status: res?.status, message: JSON.stringify(body)}), 'follow failed');
      }

      return body.friendship_status;
    } catch (err) {
      throw err instanceof InstaActionError ? err : new InstaActionError(classifyActionError(err), (err as any)?.message, Number((err as any)?.status) || undefined);
    }
  }

  /**
   * Like a post with typed errors (InstaActionError). Does not change like(); accepts the numeric media id as well as the shortcode.
   * @param mediaIdOrShortcode numeric media id (optionally `id_userid`) or the shortcode of the post URL
   */
  public async likeMedia(mediaIdOrShortcode: string, headers: { [key: string]: string } = {}, ownUserId: string = ''): Promise<LikeResponse> {
    try {
      const mediaId = /^\d+(_\d+)?$/.test(mediaIdOrShortcode) ? mediaIdOrShortcode : shortcodeToMediaID(mediaIdOrShortcode);
      const uid = ownUserId || localStorage.getItem('instaUserId') || '';
      if (!uid) {
        throw new InstaActionError('login_required', 'own user id unknown');
      }

      const signed = this.loginService.generateSignature(JSON.stringify({
        container_module: 'feed_timeline',
        nav_chain: '',
        _uid: uid,
        _uuid: this.loginService.uuid,
        radio_type: 'wifi-none',
        is_carousel_bumped_post: 'false',
        delivery_class: 'organic',
      }), {d: '0'});
      const res = await this.fetchAPI(config.instagram_api_v1, `/media/${mediaId}/like/`, {method: 'POST', data: signed, headers});
      const body: LikeResponse = res?.data;
      if (!body || body.status !== 'ok') {
        throw new InstaActionError(classifyActionError({status: res?.status, message: JSON.stringify(body)}), 'like failed');
      }

      return body;
    } catch (err) {
      throw err instanceof InstaActionError ? err : new InstaActionError(classifyActionError(err), (err as any)?.message, Number((err as any)?.status) || undefined);
    }
  }

  private async fetchAPI(
    baseURL: string,
    url: string = '',
    options: {
      method?: 'GET' | 'POST' | 'PUT' | 'DELETE',
      headers?: { [key: string]: string },
      data?: any,
      params?: { [key: string]: string | number }
    } = {},
    // kept for source compatibility; the analytics ping it fed was removed, the value is ignored
    _optParams?: { b: string; type: string }
  ): Promise<any> {
    const httpClient = new HTTP();

    const fullUrl = baseURL + url;
    const method = (options.method || 'GET').toUpperCase();

    const headers = this.buildHeaders(options.headers);
    const data = options.data || {};
    const params = options.params || {};

    try {
      let response;

      switch (method) {
        case 'GET':
          response = await httpClient.get(fullUrl, params, headers);
          break;
        case 'POST':
          response = await httpClient.post(fullUrl, data, headers);
          break;
        case 'PUT':
          response = await httpClient.put(fullUrl, data, headers);
          break;
        case 'DELETE':
          response = await httpClient.delete(fullUrl, params, headers);
          break;
        default:
          throw new Error(`❌ Unsupported method: ${method}`);
      }

      // Try to parse JSON if possible
      try {
        response.data = JSON.parse(response.data);
      } catch (err) {
        console.error(err);
        // response.data stays as string
      }

      return response;
    } catch (err) {
      throw err;
    }
  }

  private buildHeaders = (options?: any) => {
    const baseHeaders: Record<string, string | number> = {
      'User-Agent': deviceConfig.get().userAgent,
      'content-type': 'application/x-www-form-urlencoded',
      'accept-language': 'en-US',
      'x-ig-app-id': deviceConfig.get().appId,
      'X-Bloks-Version-Id': deviceConfig.get().bloksVersionId,
      'X-FB-HTTP-Engine': 'Liger',
    };

    const merged = { ...baseHeaders, ...options };

    Object.keys(merged).forEach(key => {
      merged[key] = String(merged[key]);
    });

    return merged;
  }


}
