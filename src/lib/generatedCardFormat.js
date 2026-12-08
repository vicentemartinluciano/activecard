import { ALIGN_SENTINELS, BLOCK_SENTINELS, encodeTable, encodeToggle, hasRichContent } from './richtext';
import { CALLOUT_TONES, encodeCallout, encodeCodeBlock, encodeFormatted, encodeList } from './richContent';
import { encodeLinkBlock, sanitizeLinkUrl } from './richLink';

// La IA describe bloques legibles; la app produce las marcas reales del editor.
// No se pide al modelo que improvise sentinels ni JSON codificado en URI.
export function compileGeneratedBack(value, depth = 0) {
  if (typeof value === 'string') return value.trim(); // Propuestas anteriores.
  const fail = () => { throw new Error('La IA devolvió un formato incompleto. Volvé a generar las propuestas.'); };
  if (!Array.isArray(value) || !value.length || value.length > 200 || depth > 6) return fail();
  const text = (content) => typeof content === 'string' && content.trim() ? content.trim() : fail();
  const withAlign = (align, line) => {
    if (align == null) return line;
    if (!['left', 'center', 'right'].includes(align)) return fail();
    return ALIGN_SENTINELS[align] + line;
  };
  const styled = (block, kind) => {
    const spans = block.spans;
    const flags = ['bold', 'italic', 'underline', 'strike', 'highlight', 'code'];
    const colors = ['rojo', 'naranja', 'amarillo', 'verde', 'azul', 'violeta'];
    if (
      !Array.isArray(spans) ||
      !spans.length ||
      ![null, undefined, 'left', 'center', 'right'].includes(block.align)
    ) {
      return fail();
    }
    const normalizedSpans = spans.map((span) => {
      if (
        typeof span?.text !== 'string' ||
        flags.some((key) => span[key] != null && typeof span[key] !== 'boolean') ||
        (span.color != null && !colors.includes(span.color))
      ) {
        return fail();
      }
      if (span.link == null) return span;
      if (typeof span.link !== 'object') return fail();
      const safeHref = sanitizeLinkUrl(span.link.href, { autoScheme: true });
      if (!safeHref || ![null, undefined, 'inline', 'mention'].includes(span.link.display)) {
        return fail();
      }
      return {
        ...span,
        link: { href: safeHref, display: span.link.display === 'mention' ? 'mention' : 'inline' },
      };
    });
    return encodeFormatted({ kind, align: block.align ?? null, spans: normalizedSpans });
  };
  return value.map((block) => {
    if (!block || typeof block !== 'object') return fail();
    switch (block.type) {
      case 'paragraph': return block.spans ? styled(block, 'p') : withAlign(block.align, text(block.text));
      case 'heading': {
        if (![1, 2, 3].includes(block.level)) return fail();
        return block.spans
          ? styled(block, `heading${block.level}`)
          : withAlign(block.align, BLOCK_SENTINELS[`heading${block.level}`] + text(block.text));
      }
      case 'quote':
        return block.spans
          ? styled(block, 'quote')
          : text(block.text).split('\n').map((line) => withAlign(block.align, BLOCK_SENTINELS.quote + line)).join('\n');
      case 'separator': return '---';
      case 'math': return `$$${text(block.latex)}$$`;
      case 'code': {
        if (typeof block.code !== 'string' || !block.code.trim()) return fail();
        if (block.language != null && typeof block.language !== 'string') return fail();
        return encodeCodeBlock({ language: block.language || '', code: block.code });
      }
      case 'callout': {
        if (block.tone != null && !CALLOUT_TONES.includes(block.tone)) return fail();
        if (block.icon != null && typeof block.icon !== 'string') return fail();
        const content = block.blocks !== undefined
          ? compileGeneratedBack(block.blocks, depth + 1)
          : text(block.text);
        return encodeCallout({ tone: block.tone || 'azul', icon: block.icon || '', content });
      }
      case 'link': {
        const safeUrl = sanitizeLinkUrl(block.url, { autoScheme: true });
        if (!safeUrl || ![null, undefined, 'bookmark', 'card'].includes(block.variant)) return fail();
        return encodeLinkBlock({
          url: safeUrl,
          title: typeof block.title === 'string' ? block.title.trim() : '',
          description: typeof block.description === 'string' ? block.description.trim() : '',
          variant: block.variant === 'card' ? 'card' : 'bookmark',
        });
      }
      case 'toggle': return encodeToggle(text(block.title), compileGeneratedBack(block.blocks, depth + 1));
      case 'bullets':
      case 'numbered': {
        if (!Array.isArray(block.items) || !block.items.length || block.items.length > 100) return fail();
        const start = block.start ?? 1;
        if (!Number.isSafeInteger(start) || start < 1) return fail();
        return encodeList({ ordered: block.type === 'numbered', start, items: block.items.map((item) => typeof item === 'string' ? text(item) : compileGeneratedBack(item, depth + 1)) });
      }
      case 'table': {
        const rows = block.rows;
        if (block.hasHeader != null && typeof block.hasHeader !== 'boolean') return fail();
        if (!Array.isArray(rows) || !rows.length || rows.length > 30 || !Array.isArray(rows[0]) || !rows[0].length || rows[0].length > 6 || rows.some((row) => !Array.isArray(row) || row.length !== rows[0].length)) return fail();
        const hasHeader = block.hasHeader !== false;
        return encodeTable(rows.map((row, index) => row.map((cell) => {
          if (typeof cell !== 'string') return fail();
          return { text: cell.trim(), header: hasHeader && index === 0 };
        })));
      }
      default: return fail();
    }
  }).join('\n');
}

export const compileRichBlocks = compileGeneratedBack;

export function normalizeGeneratedCard(card) {
  if (!card || typeof card.front !== 'string' || !card.front.trim()) throw new Error('La IA devolvió una tarjeta sin pregunta. Volvé a generar las propuestas.');
  const back = compileGeneratedBack(card.back);
  if (!hasRichContent(back)) throw new Error('La IA devolvió una tarjeta sin respuesta. Volvé a generar las propuestas.');
  return { front: card.front.trim(), back };
}
