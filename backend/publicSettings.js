import { documentRevision } from './documentRevision';

const array = value => Array.isArray(value) ? value : [];
const publicForms = new Map([
  ['home', raw => ({
    swiper: array(raw.swiper),
    tabList: array(raw.tabList).map(({ key, text }) => ({ key, text })),
    activityImg: typeof raw.activityImg === 'string' ? raw.activityImg : '',
    defaultTabKey: raw.defaultTabKey ?? null,
  })],
  ['searchPopular', raw => ({
    popularWords: Array.isArray(raw) ? raw : array(raw.popularWords),
  })],
  ['deliveryCompanies', raw => ({
    companies: array(raw).map(({ code, name }) => ({ code, name })),
  })],
  ['customerService', raw => {
    const duration = raw.serviceTimeDuration ?? raw.businessTime ?? '';
    return {
      servicePhone: raw.servicePhone ?? raw.telphone ?? '',
      serviceTimeDuration: Array.isArray(duration) ? duration.join(' / ') : duration,
    };
  }],
]);

export async function readPublicSettings(app, key) {
  const form = publicForms.get(key);
  if (!form) return null;
  const db = app.database();
  const { data } = await db.collection('wholesale_settings')
    .where(db.command.or([{ _id: key }, { key }])).limit(2).get();
  if (!Array.isArray(data) || data.length !== 1) throw new Error('配置记录无法直读或存在冲突');
  const { _id, _openid, key: legacyKey, ...legacy } = data[0];
  const raw = data[0].value ?? legacy;
  return {
    settings: form(raw),
    revision: await documentRevision({ exists: true, raw, baseline: raw }),
  };
}
