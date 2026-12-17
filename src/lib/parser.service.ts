import {
  FeedItem,
  FirstFrame,
  HighlightSummary,
  ImageVersions2,
  ItemStories,
  MediaType,
  MediaVariant,
  MyProfile,
  SimpleMedia,
  StoriesGraphQL,
} from '../types';

export class ParserService {

  safeCandidate = (v: any) => v?.image_versions2?.candidates?.[0] || {};
  safeVideo = (v: any) => v?.video_versions?.[0] || {};

  /** every picture size Instagram sent, widest first (the caller picks the size it needs) */
  candidatesOf(v: any): MediaVariant[] {
    const list: any[] = Array.isArray(v?.image_versions2?.candidates) ? v.image_versions2.candidates : [];

    return list
      .filter(c => typeof c?.url === 'string' && c.url)
      .map((c): MediaVariant => ({ url: c.url, width: Number(c.width) || 0, height: Number(c.height) || 0 }))
      .sort((a, b) => b.width - a.width);
  }

  /** every video quality Instagram sent, widest first (quality list for downloads) */
  videoVariantsOf(v: any): MediaVariant[] {
    const list: any[] = Array.isArray(v?.video_versions) ? v.video_versions : [];

    return list
      .filter(c => typeof c?.url === 'string' && c.url)
      .map((c): MediaVariant => ({
        url: c.url,
        width: Number(c.width) || 0,
        height: Number(c.height) || 0,
        type: c.type,
        bandwidth: c.bandwidth ?? undefined,
      }))
      .sort((a, b) => b.width - a.width);
  }

  /** one picture or video with all its sizes (carousel children, reels, posts) */
  simpleMedia(v: any): SimpleMedia {
    const img = this.safeCandidate(v);
    const vid = this.safeVideo(v);
    const isImage = v?.media_type === MediaType.IMAGE;

    return {
      id: String(v?.id ?? ''),
      type: isImage ? 'image' : 'video',
      thumbnail: img.url || '',
      url: isImage ? img.url || '' : vid.url || '',
      dimensions: {
        height: (isImage ? img.height : vid.height) || 0,
        width: (isImage ? img.width : vid.width) || 0,
      },
      candidates: this.candidatesOf(v),
      variants: this.videoVariantsOf(v),
    };
  }

  /** highlights_tray response -> list for the profile (id keeps the "highlight:" prefix reels_media needs) */
  parseHighlightsTray(data: any): HighlightSummary[] {
    const tray: any[] = Array.isArray(data?.tray) ? data.tray : [];

    return tray
      .filter(h => h?.id)
      .map((h): HighlightSummary => ({
        id: String(h.id),
        title: h.title || '',
        coverUrl: h.cover_media?.cropped_image_version?.url || h.cover_media?.full_image_version?.url || '',
        mediaCount: Number(h.media_count || 0),
      }));
  }

  /** users/{id}/info/ -> the fields the profile screen shows */
  parseProfile(user: any): MyProfile {
    return {
      id: String(user?.pk ?? user?.id ?? ''),
      username: user?.username || '',
      fullName: user?.full_name || '',
      biography: user?.biography || '',
      profilePicUrl: user?.hd_profile_pic_url_info?.url || user?.profile_pic_url || '',
      followerCount: Number(user?.follower_count ?? 0),
      followingCount: Number(user?.following_count ?? 0),
      mediaCount: Number(user?.media_count ?? 0),
      isPrivate: Boolean(user?.is_private),
      isVerified: Boolean(user?.is_verified),
    };
  }

  /** reels_media response: reels keyed by id ("highlight:123" or a user id) -> the stories of each */
  parseReelsMedia(data: any): Record<string, { id: string; title: string; username: string; media: ItemStories[] }> {
    const out: Record<string, any> = {};
    const reels = data?.reels && typeof data.reels === 'object' ? data.reels : {};

    Object.keys(reels).forEach(key => {
      const reel = reels[key];
      const items: any[] = Array.isArray(reel?.items) ? reel.items : [];
      out[key] = {
        id: String(reel?.id ?? key),
        title: reel?.title || '',
        username: reel?.user?.username || '',
        media: items.length ? this.parseStories({ ...reel, items } as StoriesGraphQL) : [],
      };
    });

    return out;
  }

  parseInstagramFeedItems(graphqlItems: any[]): FeedItem[] {
    return graphqlItems.map((item: any): FeedItem => {
      const img = item.image_versions2?.candidates?.[0] || {};
      const vid = item.video_versions?.[0] || {};

      const thumbImageDefault = this.selectMiddleNonSquareImage(item.image_versions2);

      return {
        like_and_view_counts_disabled: item.like_and_view_counts_disabled,
        has_privately_liked: item.has_privately_liked,
        is_post_live_clips_media: item.is_post_live_clips_media,
        is_quiet_post: item.is_quiet_post,
        taken_at: item.taken_at,
        has_tagged_users: item.has_tagged_users,
        media_type: item.media_type,
        code: item.code,
        caption: item.caption ? { text: item.caption.text } : undefined,
        play_count: item.play_count,
        has_views_fetching: item.has_views_fetching,
        ig_play_count: item.ig_play_count,
        image_versions2: item.image_versions2
          ? {
            candidates: item.image_versions2.candidates.map((c: any) => ({
              height: c.height,
              width: c.width,
              url: c.url,
            })),
          }
          : undefined,
        original_width: item.original_width,
        original_height: item.original_height,
        is_artist_pick: item.is_artist_pick,
        location: item.location
          ? {
            pk: item.location.pk,
            facebook_places_id: item.location.facebook_places_id,
            external_source: item.location.external_source,
            name: item.location.name,
            address: item.location.address,
            city: item.location.city,
            has_viewer_saved: item.location.has_viewer_saved,
            short_name: item.location.short_name,
            lng: item.location.lng,
            lat: item.location.lat,
          }
          : undefined,
        lng: item.lng,
        lat: item.lat,
        like_count: item.like_count,
        number_of_qualities: item.number_of_qualities,
        video_versions: item.video_versions?.map((v: any) => ({
          id: v.id,
          url: v.url,
          type: v.type,
          height: v.height,
          width: v.width,
          bandwidth: v.bandwidth ?? null,
        })),
        video_duration: item.video_duration,
        has_audio: item.has_audio,
        thumbnail: img.url || '',
        thumbnailDefault: thumbImageDefault?.url || '',
        candidates: this.candidatesOf(item),
        variants: this.videoVariantsOf(item),
        carousel: Array.isArray(item.carousel_media) ? item.carousel_media.map((m: any) => this.simpleMedia(m)) : undefined,
        product_type: item.product_type,
        url: item.media_type === MediaType.IMAGE ? img.url || '' : vid.url || '',
        type: item.media_type === MediaType.IMAGE ? 'image' : 'video',
        dimensions: {
          height: item.media_type === MediaType.IMAGE ? img.height || 0 : vid.height || 0,
          width: item.media_type === MediaType.IMAGE ? img.width || 0 : vid.width || 0,
        },
      };
    });
  }

  /**
   *
   * @param {StoriesGraphQL} metadata
   * @returns {ItemStories[]}
   */
  parseStories = (metadata: StoriesGraphQL): ItemStories[] => {
    const items = metadata.items;
    const storyList: ItemStories[] = [];

    items.forEach(item => {
      const img = this.safeCandidate(item);

      const thumbImageDefault = this.selectMiddleNonSquareImage(item.image_versions2);

      const baseStory = {
        id: item.id,
        taken_at: item.taken_at,
        expiring_at: item.expiring_at,
        original_width: item.original_width,
        original_height: item.original_height,
        caption: item.caption,
        thumbnail: img.url || '',
        thumbnailDefault: thumbImageDefault?.url || '',
        candidates: this.candidatesOf(item),
      };

      if (item.media_type === 1) {
        // Image
        // @ts-ignore
        storyList.push({
          ...baseStory,
          type: 'image',
          mimetype: 'image/jpeg',
          url: img.url,
          has_audio: item.has_audio !== undefined ? item.has_audio : false,
          video_duration: 0,
        });
      } else {
        const vid = this.safeVideo(item);

        // Video
        // @ts-ignore
        storyList.push({
          ...baseStory,
          type: 'video',
          mimetype: 'video/mp4',
          url: vid.url,
          has_audio: item.has_audio !== undefined ? item.has_audio : false,
          video_duration: item.video_duration !== undefined ? item.video_duration : 0,
          variants: this.videoVariantsOf(item),
        });
      }
    });

    return storyList;
  }

  private selectMiddleNonSquareImage(imageVersions: ImageVersions2): FirstFrame | undefined {
    if (!imageVersions?.candidates?.length) return undefined;

    // 1. Filtere alle quadratischen Bilder raus
    const nonSquareCandidates = imageVersions.candidates.filter(img => img.width !== img.height);

    if (nonSquareCandidates.length <= 2) {
      // Wenn nur 2 oder weniger Bilder übrig sind,
      // gibt es keine "Mitte" zwischen kleinstem und größtem
      return undefined;
    }

    // 2. Sortiere nach Breite aufsteigend
    nonSquareCandidates.sort((a, b) => a.width - b.width);

    // 3. Wähle das Bild zwischen kleinstem und größtem (also z.B. das zweite Bild)
    // Hier kannst du auch nonSquareCandidates[Math.floor(nonSquareCandidates.length / 2)] nehmen,
    // falls es mehrere mittlere Bilder gibt
    return nonSquareCandidates[1];
  }
}
