interface EmbyPerson {
  Id: string;
}

interface EmbyItemCountResponse {
  TotalRecordCount?: number;
}

interface EmbyPersonSearchResponse {
  Items?: unknown;
}

const EMBY_REQUEST_TIMEOUT_MS = 15_000;
const MAX_PERSON_REQUESTS = 4;

async function fetchEmbyJson<T>(url: string, failureMessage: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), EMBY_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`${failureMessage}${response.status} ${response.statusText}`.trim());
    }
    return (await response.json()) as T;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Emby 请求超时，请检查服务地址和网络连接。');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function isEmbyPerson(value: unknown): value is EmbyPerson {
  return (
    value !== null &&
    typeof value === 'object' &&
    'Id' in value &&
    typeof (value as { Id?: unknown }).Id === 'string'
  );
}

export async function fetchActressCountFromEmby(embyPersonIds: string[]): Promise<number> {
  if (embyPersonIds.length === 0) {
    return 0;
  }

  const baseUrl = process.env.EMBY_SERVER_URL?.replace(/\/$/, '');
  const apiKey = process.env.EMBY_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error('请在配置中填写 Emby 服务地址和 API Key。');
  }

  let total = 0;
  for (let i = 0; i < embyPersonIds.length; i += MAX_PERSON_REQUESTS) {
    const batch = embyPersonIds.slice(i, i + MAX_PERSON_REQUESTS);
    const counts = await Promise.allSettled(batch.map(async (personId) => {
      const params = new URLSearchParams({
        Recursive: 'true',
        IncludeItemTypes: 'Movie,Video',
        PersonIds: personId,
        Limit: '1',
        api_key: apiKey,
      });
      const url = `${baseUrl}/emby/Items?${params.toString()}`;
      const data = await fetchEmbyJson<EmbyItemCountResponse | null>(url, 'Emby 影片数量请求失败：');
      const count = data?.TotalRecordCount;
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw new Error('Emby 影片数量响应无效。');
      }
      return count;
    }));
    for (const result of counts) {
      if (result.status === 'rejected') throw result.reason;
      total += result.value;
      if (total > 2147483647) throw new Error('Emby 影片数量超出台账可保存的范围。');
    }
  }
  return total;
}

export async function fetchEmbyIdsByName(actressName: string): Promise<string[]> {
  const baseUrl = process.env.EMBY_SERVER_URL?.replace(/\/$/, '');
  const apiKey = process.env.EMBY_API_KEY;

  if (!baseUrl || !apiKey) {
    throw new Error('请在配置中填写 Emby 服务地址和 API Key。');
  }

  const term = actressName.trim();
  if (!term) {
    return [];
  }

  const params = new URLSearchParams({
    searchTerm: term,
    api_key: apiKey,
  });

  const url = `${baseUrl}/emby/Persons?${params.toString()}`;

  const data = await fetchEmbyJson<EmbyPersonSearchResponse | null>(url, 'Emby 人物查询失败：');
  if (!Array.isArray(data?.Items)) throw new Error('Emby 人物搜索响应无效。');
  const ids = data.Items.filter(isEmbyPerson).map((person) => person.Id.trim());
  return [...new Set(ids.filter(Boolean))];
}
