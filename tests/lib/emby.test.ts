import { fetchActressCountFromEmby, fetchEmbyIdsByName } from '../../apps/desktop/core/embyApi';

describe('Emby Fetcher', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
    process.env.EMBY_SERVER_URL = 'http://fake-emby-server:8096';
    process.env.EMBY_API_KEY = 'fake-api-key';
  });

  it('should fetch and return actress count from Emby', async () => {
    const embyPersonId = '12345';
    const mockApiResponse = {
      Items: [],
      TotalRecordCount: 42,
    };

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => mockApiResponse,
    });

    const count = await fetchActressCountFromEmby([embyPersonId]);

    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(`/emby/Items?Recursive=true&IncludeItemTypes=Movie%2CVideo&PersonIds=${embyPersonId}&Limit=1`),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(count).toBe(42);
  });

  it('limits multi-ID fan-out and sums all batches', async () => {
    let active = 0, peak = 0;
    (global.fetch as jest.Mock).mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { ok: true, json: async () => ({ TotalRecordCount: 3 }) };
    });
    await expect(fetchActressCountFromEmby(Array.from({ length: 11 }, (_, i) => String(i)))).resolves.toBe(33);
    expect(peak).toBe(4);
  });

  it('rejects totals beyond the database integer range', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: true, json: async () => ({ TotalRecordCount: 2147483647 }) });
    await expect(fetchActressCountFromEmby(['a', 'b'])).rejects.toThrow('超出');
  });

  it('keeps a real zero count distinct from a request failure', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ TotalRecordCount: 0 }),
    });

    await expect(fetchActressCountFromEmby(['12345'])).resolves.toBe(0);
  });

  it('rejects a fractional count returned by Emby', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ TotalRecordCount: 2.5 }),
    });

    await expect(fetchActressCountFromEmby(['12345'])).rejects.toThrow('Emby 影片数量响应无效');
  });

  it('should reject if the fetch fails', async () => {
    const embyPersonId = '12345';

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
    });

    await expect(fetchActressCountFromEmby([embyPersonId])).rejects.toThrow('Emby 影片数量请求失败：500 Internal Server Error');
  });

  it('should reject if the response is not valid JSON', async () => {
    const embyPersonId = '12345';

    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => { throw new Error('Invalid JSON'); },
    });

    await expect(fetchActressCountFromEmby([embyPersonId])).rejects.toThrow('Invalid JSON');
  });

  it('rejects the whole count when any linked Emby person request fails', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ TotalRecordCount: 12 }) })
      .mockResolvedValueOnce({ ok: false, status: 503, statusText: 'Unavailable' });

    await expect(fetchActressCountFromEmby(['p1', 'p2'])).rejects.toThrow('Emby 影片数量请求失败：503 Unavailable');
  });

  it('times out if Emby sends headers but stalls while sending the JSON body', async () => {
    jest.useFakeTimers();
    try {
      (global.fetch as jest.Mock).mockImplementation(async (_url, { signal }: { signal: AbortSignal }) => ({
        ok: true,
        json: () => new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        }),
      }));

      const count = fetchActressCountFromEmby(['p1']);
      const outcome = count.catch((error: Error) => error.message);
      await jest.advanceTimersByTimeAsync(15_000);

      await expect(Promise.race([outcome, Promise.resolve('still pending')])).resolves.toContain('Emby 请求超时');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('fetchEmbyIdsByName', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
    process.env.EMBY_SERVER_URL = 'http://fake-emby-server:8096';
    process.env.EMBY_API_KEY = 'fake-api-key';
  });

  it('uses /emby/Persons when the server responds 200', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ Items: [{ Id: 'p1' }, { Id: 'p2' }] }),
    });

    const ids = await fetchEmbyIdsByName('Test Actor');

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringMatching(/\/emby\/Persons\?/),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(ids).toEqual(['p1', 'p2']);
  });

  it('returns empty array for whitespace-only name without calling fetch', async () => {
    await expect(fetchEmbyIdsByName('   ')).resolves.toEqual([]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('reports an invalid response separately from an empty result', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({ ok: true, json: async () => ({}) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ Items: [] }) });

    await expect(fetchEmbyIdsByName('Test Actor')).rejects.toThrow('Emby 人物搜索响应无效');
    await expect(fetchEmbyIdsByName('Test Actor')).resolves.toEqual([]);
  });

  it('returns only nonempty, distinct person IDs', async () => {
    (global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ Items: [{ Id: '' }, { Id: '   ' }, { Id: 'p1' }, { Id: 'p1' }] }),
    });

    await expect(fetchEmbyIdsByName('Test Actor')).resolves.toEqual(['p1']);
  });
});
