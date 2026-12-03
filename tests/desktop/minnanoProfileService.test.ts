import { fetchMinnanoActressProfile, parseMinnanoActressProfileHtml } from '../../apps/desktop/core/minnanoProfileService';

describe('minnano profile service', () => {
  const profileUrl = 'https://www.minnano-av.com/actress832690.html';
  const profileHtml = '<h1>奥田咲<span>おくださき / Okuda Saki</span></h1><div class="act-profile"></div>';
  const searchResponse = (html: string) => ({
    ok: true,
    url: 'https://www.minnano-av.com/search_result.php',
    text: async () => html,
  }) as Response;
  const profileResponse = { ...searchResponse(profileHtml), url: profileUrl } as Response;
  const candidate = (id: number, name: string, reading = '') =>
    `<tr><td><h2 class="ttl"><a href="actress${id}.html">${name}</a></h2><p class="furi">${reading}</p></td></tr>`;

  afterEach(() => jest.restoreAllMocks());

  it('normalizes spaces in a Japanese name and uses the redirected detail page', async () => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(profileResponse);

    await expect(fetchMinnanoActressProfile('奥田　咲')).resolves.toMatchObject({ sourceUrl: profileUrl });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('search_word=%E5%A5%A5%E7%94%B0%E5%92%B2');
  });

  it('recognizes the detail page after Electron following a redirect omits the response URL', async () => {
    const request = jest.fn().mockResolvedValue(new Response(
      `<link rel="canonical" href="${profileUrl}">${profileHtml}`,
    ));
    await expect(fetchMinnanoActressProfile('奥田咲', undefined, request))
      .resolves.toMatchObject({ sourceUrl: profileUrl, roman: 'Okuda Saki' });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, profileUrl])('reports a site challenge for either route (%s)', async (sourceUrl) => {
    const request = jest.fn().mockResolvedValue(new Response('Just a moment', {
      status: 403, headers: { 'cf-mitigated': 'challenge' },
    }));
    await expect(fetchMinnanoActressProfile('奥田咲', sourceUrl, request))
      .rejects.toThrow('Minnano 要求浏览器验证');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not treat a search page canonical link as a profile', async () => {
    const request = jest.fn().mockResolvedValue(new Response(
      '<link rel="canonical" href="https://www.minnano-av.com/search_result.php"><h1>Search <span>0</span></h1>',
    ));
    await expect(fetchMinnanoActressProfile('奥田咲', undefined, request))
      .rejects.toThrow('没有找到姓名匹配的演员');
  });

  it('uses the unique exact name instead of the first link on a results page', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(searchResponse(`
        <a href="actress100.html">推荐</a>
        <table>${candidate(200, '奥田咲子')}${candidate(832690, '奥田咲')}</table>`))
      .mockResolvedValueOnce(profileResponse);

    await expect(fetchMinnanoActressProfile('奥田咲')).resolves.toMatchObject({ matchedName: '奥田咲' });
    expect(fetchMock.mock.calls[1][0]).toBe(profileUrl);
  });

  it('matches a roman name in the results and handles repeated links to the same profile', async () => {
    const fetchMock = jest.spyOn(global, 'fetch')
      .mockResolvedValueOnce(searchResponse(`
        <table>${candidate(200, '奥田咲子', 'Okuda Sakiko')}${candidate(832690, '奥田咲', 'おくださき / Okuda Saki')}${candidate(832690, '奥田咲', 'Okuda Saki')}</table>`))
      .mockResolvedValueOnce(profileResponse);

    await expect(fetchMinnanoActressProfile('Okuda Saki')).resolves.toMatchObject({ sourceUrl: profileUrl });
    expect(fetchMock.mock.calls[1][0]).toBe(profileUrl);
  });

  it.each([
    ['zero results', '<h1>「奥田咲」の検索結果<span>0 名</span></h1>', '没有找到姓名匹配的演员'],
    ['partial match', candidate(200, '奥田咲子'), '没有找到姓名匹配的演员'],
    ['ambiguous match', candidate(200, '奥田咲') + candidate(832690, '奥田咲'), '找到多位同名演员'],
  ])('does not import a profile for %s', async (_scenario, html, error) => {
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue(searchResponse(html));

    await expect(fetchMinnanoActressProfile('奥田咲')).rejects.toThrow(error);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('parses actress profile fields from Minnano html', () => {
    const html = `
      <html>
        <head>
          <link rel="canonical" href="https://www.minnano-av.com/actress832690.html">
          <meta property="og:image" content="https://www.minnano-av.com/img/actress/832690.jpg">
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "Person",
              "name": "奥田咲",
              "alternateName": "おくださき",
              "additionalName": "Okuda Saki",
              "birthDate": "1992-06-15",
              "url": "https://www.minnano-av.com/actress832690.html"
            }
          </script>
        </head>
        <body>
          <h1>奥田咲<span>おくださき / Okuda Saki</span></h1>
          <div class="act-profile">
            <table>
              <tr><td><span>生年月日</span><p>1992年06月15日（現在 33歳）</p></td></tr>
              <tr><td><span>サイズ</span><p>T148 / B92(<a>Hカップ</a>) / W55 / H80 / S</p></td></tr>
              <tr><td><span>AV出演期間</span><p>2011年 -</p></td></tr>
              <tr><td><span>別名</span><p>奥田さき、Okuda Alias</p></td></tr>
              <tr>
                <td><span>タグ</span>
                  <div class="tagarea">
                    <a>美爆乳</a>
                    <a>巨乳</a>
                    <a>パフィーニップル，美体，美肌</a>
                  </div>
                </td>
              </tr>
            </table>
          </div>
        </body>
      </html>
    `;

    expect(parseMinnanoActressProfileHtml(html, 'https://example.test')).toEqual({
      sourceUrl: 'https://www.minnano-av.com/actress832690.html',
      avatarUrl: 'https://www.minnano-av.com/img/actress/832690.jpg',
      matchedName: '奥田咲',
      roman: 'Okuda Saki',
      aliases: ['奥田さき', 'Okuda Alias'],
      birthday: '1992年06月15日',
      cup: 'H',
      bust: '92',
      waist: '55',
      hip: '80',
      career_from: '2011年',
      career_to: '',
      tags: ['美爆乳', '巨乳', 'パフィーニップル', '美体', '美肌'],
    });
  });

  it('does not treat pronunciation as aliases', () => {
    const html = `
      <html>
        <head>
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "Person",
              "name": "奥田咲",
              "alternateName": "おくださき",
              "additionalName": "Okuda Saki"
            }
          </script>
        </head>
        <body>
          <h1>奥田咲<span>おくださき / Okuda Saki</span></h1>
          <div class="act-profile"><table><tr><td><span>タグ</span><div class="tagarea"><a>美人</a></div></td></tr></table></div>
        </body>
      </html>
    `;

    expect(parseMinnanoActressProfileHtml(html, 'https://example.test').aliases).toEqual([]);
  });

  it('fetches directly from a configured Minnano profile URL before searching by name', async () => {
    const html = `
      <html>
        <head><link rel="canonical" href="https://www.minnano-av.com/actress832690.html"></head>
        <body>
          <h1>奥田咲<span>おくださき / Okuda Saki</span></h1>
          <div class="act-profile"><table><tr><td><span>タグ</span><div class="tagarea"><a>美人</a></div></td></tr></table></div>
        </body>
      </html>
    `;
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
      ok: true,
      url: 'https://www.minnano-av.com/actress832690.html',
      text: async () => html,
    } as Response);

    const profile = await fetchMinnanoActressProfile('错误候选', 'http://minnano-av.com/actress832690.html?from=test');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://www.minnano-av.com/actress832690.html?from=test',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(profile.matchedName).toBe('奥田咲');
    expect(profile.sourceUrl).toBe('https://www.minnano-av.com/actress832690.html');
    fetchMock.mockRestore();
  });

  it('rejects non-profile Minnano source URLs', async () => {
    await expect(fetchMinnanoActressProfile('奥田咲', 'https://www.minnano-av.com/search_result.php')).rejects.toThrow(
      'Minnano 页面地址必须是女优详情页',
    );
  });
});
