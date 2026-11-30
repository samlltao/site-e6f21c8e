// The words the site's own code writes, in every language the site serves.
//
// Page copy lives in content/*.json. Everything else a visitor reads comes
// from here: a tool's labels, buttons, placeholders, progress and result
// states, error messages and their fixes, aria-labels, the header's and the
// footer's own words. A component never writes a sentence inline.
//
// How a page uses it: the page (a server component) knows its language
// (the resolved locale's code, or siteConfig.language) and passes
// `uiStringsFor(language)` to its "use client" tool as a prop; the tool
// renders `t.someKey`. This module imports nothing, so a client component
// that does import it ships only these strings, never lib/site-config.json.
// A new language is then a data change: add its entry below and its pages
// under /{code}/, and no component changes.
//
// The site's to write and extend: the starter ships it empty.

/** Every string the site's code uses, in the primary language. */
const primary = {
  skip: '跳至主要内容', nav: '主导航', menu: '菜单', signIn: '登录', footer: '网站索引',
  toolName: '人声和伴奏分轨', choose: '选择歌曲', replace: '更换歌曲', drop: '也可拖入歌曲文件',
  formats: 'MP3、WAV；其他格式取决于浏览器能否解码。',
  localNote: '歌曲留在本机；首次运行下载约 54.5 MB 模型。',
  start: '分离这首歌', reselect: '返回选歌', missing: '请先选择歌曲', reading: '正在读取歌曲', selected: '歌曲已读取',
  long: '这首歌较长，可能需要更多时间和内存。可以继续分离。',
  downloadModel: '正在下载模型', init: '正在加载模型', separate: '正在分离人声与伴奏', encode: '正在生成 WAV',
  progress: '分离进度', canceled: '已取消，可以重新分离。', cancel: '取消分离', clear: '清除歌曲', retry: '重试分离',
  readError: '无法读取这首歌。请选择未损坏、浏览器可解码的 MP3 或 WAV。',
  downloadError: '模型下载失败。请检查网络后重试；歌曲没有上传。',
  modelError: '本机未能完成分离。请关闭其他标签页释放内存后重试。',
  playbackError: '无法开始试听。请再次按播放。',
  tracks: '对齐的音轨', voice: '人声', backing: '伴奏', original: '原曲', play: '播放{name}', pause: '暂停{name}',
  mute: '静音', unmute: '取消静音', seek: '共享播放位置', save: '下载{name} WAV', faq: '常见问题', checked: '核查日期：',
  cloudCta: '查看云端订阅', toolCta: '使用人声分离',
} satisfies Record<string, string>;

export type UiStringKey = keyof typeof primary;
export type UiStrings = Record<UiStringKey, string>;

/** Each secondary language, keyed by its locale code ("es", "pt"). Written
 * for that market, not translated word for word: its examples, units and
 * genres are the ones its visitors know. A key left out shows the primary
 * text, which QA reports on that locale's pages. */
const translations: Record<string, Partial<UiStrings>> = {
};

/** The strings of one language, the primary text filling any key it lacks. */
export function uiStringsFor(language: string): UiStrings {
  const code = (language || "").trim().toLowerCase();
  const own = translations[code] ?? translations[code.split("-")[0]] ?? {};
  return { ...primary, ...own } as UiStrings;
}

/** Fill "{name}" slots: formatMessage(t.toolErrorTooLarge, { limit: "50 MB" }). */
export function formatMessage(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (slot, name: string) => (name in values ? String(values[name]) : slot));
}

/** A number as this language writes it (1,234.5 or 1.234,5). */
export function formatNumber(value: number, language: string, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(language || "en", options).format(value);
}

/** A price in its own currency, as this language writes it (R$ 29,90, 9,99 €). */
export function formatPrice(amount: number, currency: string, language: string): string {
  return new Intl.NumberFormat(language || "en", { style: "currency", currency }).format(amount);
}
