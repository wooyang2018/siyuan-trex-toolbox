/**
 * 拖块的 meta 引用
 *
 * 把整块拖进 AI 输入框时，思源侧只负责「这是哪一块」，正文由 DSH 自己按 ID 去取
 * （会话里有 `mcp__siyuan__*` 工具）。所以这里生成一行自描述的引用，而不是搬运
 * 整块 Markdown：
 *
 *   <siyuan-block id="20231201120000-abcdefg" type="paragraph" doc="…" anchor="…" />
 *
 * 拖的是**选区**时再多带一段 `selection="12-48"`（块内字符偏移），模型据此知道
 * 用户指的是块里的哪一段，不用反问，也不用把整块正文读一遍。
 *
 * 三个设计取舍：
 *   1. **只读 DOM，不发请求。** 类型与锚文本都从被拖动的元素上取，drop 时同步出结果，
 *      不给拖拽加一次网络等待。
 *   2. **缺什么就省什么。** 图片、表格没有文本 → 省掉 `anchor`；取不到文档 ID →
 *      省掉 `doc`，而不是留一串空属性让模型猜。
 *   3. **模板可改。** 格式收在设置里（`{id} {type} {doc} {anchor} {selection}`），默认值
 *      就是上面那行；自定义模板里没有 `{id}` 时回退默认，避免插进去一段没有 ID 的废引用。
 */

/** 生成引用所需的最小信息 */
export interface BlockMeta {
    id: string;
    /** 归一化后的块类型：paragraph / heading h2 / table … */
    type: string;
    /** 所属文档 ID，可为空 */
    doc: string;
    /** 块首段文本（截断），可为空 */
    anchor: string;
    /** 拖选区时的块内偏移区间（码点计，形如 `12-48`）；整块拖动时没有 */
    selection?: string;
}

/** 默认模板；也是设置面板里的初始值 */
export const DEFAULT_BLOCK_REF_TEMPLATE =
    '<siyuan-block id="{id}" type="{type}" doc="{doc}" anchor="{anchor}"{selection} />';

/** 锚文本最多保留多少字符（超出用 … 收尾） */
export const MAX_ANCHOR_CHARS = 40;

/** 思源块 ID：14 位时间戳 + 7 位 base36 后缀 */
const BLOCK_ID_RE = /^\d{14}-[0-9a-z]{7}$/i;

/** SiYuan 的 `data-type` → 人类可读类型 */
const TYPE_ALIASES: Record<string, string> = {
    nodeparagraph: 'paragraph',
    nodeheading: 'heading',
    nodelist: 'list',
    nodelistitem: 'list-item',
    nodecodeblock: 'code',
    nodetable: 'table',
    nodeblockquote: 'blockquote',
    nodesuperblock: 'superblock',
    nodemathblock: 'math',
    nodethematicbreak: 'divider',
    nodeimage: 'image',
    nodeiframe: 'iframe',
    nodevideo: 'video',
    nodeaudio: 'audio',
    nodewidget: 'widget',
    nodehtmlblock: 'html',
    nodeblockqueryembed: 'query-embed',
    nodeattributeview: 'database',
    nodedocument: 'document',
};

/** 空白归一：换行/多空格压成一个空格 */
const collapse = (text: string): string => (text ?? '').replace(/\s+/g, ' ').trim();

/** 截断到 MAX_ANCHOR_CHARS（按码点算，避免把代理对劈开） */
const truncate = (text: string): string => {
    const chars = Array.from(text);
    if (chars.length <= MAX_ANCHOR_CHARS) return text;
    return `${chars.slice(0, MAX_ANCHOR_CHARS - 1).join('')}…`;
};

/**
 * 归一化块类型。
 *
 * 标题带上级别（`heading h2`）—— 这是唯一一个「级别比类型本身更重要」的块；
 * 其余块只用类型名，语言、列表样式之类留给 DSH 自己查。
 */
export function normalizeBlockType(rawType: string | null | undefined, subtype?: string | null): string {
    const raw = (rawType ?? '').trim();
    if (!raw) return 'block';
    const alias = TYPE_ALIASES[raw.toLowerCase()];
    if (alias === 'heading') {
        const level = (subtype ?? '').trim().toLowerCase();
        return /^h[1-6]$/.test(level) ? `heading ${level}` : 'heading';
    }
    if (alias) return alias;
    // 未知块：去掉 Node 前缀后小写，至少比原样大写好读
    const fallback = raw.replace(/^node/i, '').toLowerCase();
    return fallback || 'block';
}

/** XML 属性值转义：引用要能被正则/解析器无歧义地切开 */
export function escapeAttribute(value: string): string {
    return (value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/**
 * 从被拖动的块元素读 meta。
 *
 * @param element 最近的 `[data-node-id]` 元素（可以是 null）
 * @param docId   所属文档 ID（调用方从 `getActiveDoc()` 取）
 * @returns 拿不到块 ID 时返回 null —— 调用方据此降级
 */
export function readBlockMeta(element: any, docId = ''): BlockMeta | null {
    if (!element || typeof element.getAttribute !== 'function') return null;
    const attr = (name: string): string => {
        try {
            return element.getAttribute(name) ?? '';
        } catch {
            return '';
        }
    };

    const id = attr('data-node-id').trim();
    if (!BLOCK_ID_RE.test(id)) return null;

    const doc = docId.trim();

    return {
        id,
        type: normalizeBlockType(attr('data-type'), attr('data-subtype')),
        doc: BLOCK_ID_RE.test(doc) ? doc : '',
        anchor: truncate(collapse(String(element.textContent ?? ''))),
    };
}

/**
 * 校验选区偏移。
 *
 * 只接受 `起-止` 的纯数字区间且起 < 止：写进 XML 属性后模型会照着切字符，
 * 脏值（浏览器给的怪范围、旧配置里的残值）宁可丢掉，也不要让它变成
 * 「看起来有定位、其实切出来是空的」。
 */
const normalizeSelection = (raw: string | null | undefined): string => {
    const matched = (raw ?? '').trim().match(/^(\d+)-(\d+)$/);
    if (!matched) return '';
    const start = Number(matched[1]);
    const end = Number(matched[2]);
    return start < end ? `${start}-${end}` : '';
};

/**
 * 按模板生成引用行。
 *
 * @param meta     块信息；没有 id 时返回空串（调用方降级为纯块 ID）
 * @param template 形如 `<siyuan-block id="{id}" … />`；空或缺少 `{id}` 时用默认模板
 */
export function formatBlockReference(meta: BlockMeta | null | undefined, template = ''): string {
    if (!meta?.id) return '';

    let tpl = (template ?? '').trim();
    if (!tpl || !tpl.includes('{id}')) tpl = DEFAULT_BLOCK_REF_TEMPLATE;

    const selection = normalizeSelection(meta.selection);

    let out = tpl
        .replace(/\{id\}/g, () => escapeAttribute(meta.id))
        .replace(/\{type\}/g, () => escapeAttribute(meta.type || 'block'))
        .replace(/\{doc\}/g, () => escapeAttribute(meta.doc || ''))
        .replace(/\{anchor\}/g, () => escapeAttribute(meta.anchor || ''))
        // 前导空格收进替换值里：没有选区时替换成空串，模板本身就不会留下双空格
        .replace(/\{selection\}/g, () => (selection ? ` selection="${escapeAttribute(selection)}"` : ''));

    // 缺 doc / anchor 时整段属性删掉，而不是留下 `doc=""`
    out = out.replace(/\s+(?:doc|anchor)=""/g, '');
    // 兜底：自定义模板里占位符挨在一起、或用户自己在模板里多打了空格
    return collapse(out);
}
