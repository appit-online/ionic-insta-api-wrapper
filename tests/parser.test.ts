import { ParserService } from '../src/lib/parser.service';

const parser = new ParserService();
const img = (w: number, h: number) => ({ url: `https://cdn/${w}x${h}.jpg`, width: w, height: h });

describe('ParserService', () => {
  it('gives all picture sizes widest first', () => {
    const c = parser.candidatesOf({ image_versions2: { candidates: [img(320, 568), img(1080, 1920), img(720, 1280)] } });

    expect(c.map(x => x.width)).toEqual([1080, 720, 320]);
  });

  it('keeps candidates on stories and the qualities on story videos', () => {
    const stories = parser.parseStories({
      items: [
        { id: '1', media_type: 1, image_versions2: { candidates: [img(1080, 1920), img(540, 960)] } },
        { id: '2', media_type: 2, image_versions2: { candidates: [img(1080, 1920)] }, video_versions: [{ url: 'u720', width: 720, height: 1280, type: 101 }, { url: 'u1080', width: 1080, height: 1920, type: 102 }] },
      ],
    } as any);

    expect(stories[0].candidates?.map(c => c.width)).toEqual([1080, 540]);
    expect(stories[1].variants?.map(v => v.url)).toEqual(['u1080', 'u720']);
    expect(stories[1].url).toBe('u720'); // unchanged: first version as Instagram sent it
  });

  it('parses a highlights tray', () => {
    const list = parser.parseHighlightsTray({ tray: [{ id: 'highlight:17', title: 'Trip', media_count: 4, cover_media: { cropped_image_version: { url: 'c.jpg' } } }, { title: 'no id' }] });

    expect(list).toEqual([{ id: 'highlight:17', title: 'Trip', coverUrl: 'c.jpg', mediaCount: 4 }]);
  });

  it('parses reels_media for highlights', () => {
    const out = parser.parseReelsMedia({ reels: { 'highlight:17': { id: 'highlight:17', title: 'Trip', user: { username: 'me' }, items: [{ id: '9', media_type: 1, image_versions2: { candidates: [img(1080, 1920)] } }] } } });

    expect(out['highlight:17'].title).toBe('Trip');
    expect(out['highlight:17'].media).toHaveLength(1);
    expect(parser.parseReelsMedia(null)).toEqual({});
  });

  it('parses the own profile with safe defaults', () => {
    const p = parser.parseProfile({ pk: 5, username: 'me', follower_count: 12, hd_profile_pic_url_info: { url: 'hd.jpg' } });

    expect(p).toMatchObject({ id: '5', username: 'me', followerCount: 12, followingCount: 0, profilePicUrl: 'hd.jpg', isPrivate: false });
  });

  it('keeps carousel children with their sizes in feed items', () => {
    const items = parser.parseInstagramFeedItems([{ media_type: 8, product_type: 'carousel_container', carousel_media: [{ id: 'a', media_type: 1, image_versions2: { candidates: [img(1080, 1080)] } }] }]);

    expect(items[0].carousel?.[0].candidates).toHaveLength(1);
  });
});
