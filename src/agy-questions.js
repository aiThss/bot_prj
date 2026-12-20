/**
 * agy-questions.js — Structured Question & Option Parser for Antigravity (/grill-me, ask_question, etc.)
 *
 * 1. Prefers native `pendingQuestions` captured from `ask_question` stream-json events.
 * 2. Falls back to detecting explicit choice questions in agent markdown responses
 *    (e.g. `/grill-me` or `/plan` asking the user to pick among numbered/lettered options).
 */

export function normalizeQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions)) return [];
  const out = [];
  for (const q of rawQuestions) {
    if (!q || typeof q !== 'object') continue;
    const question = String(q.question || q.prompt || q.title || '').trim();
    const rawOpts = Array.isArray(q.options) ? q.options : [];
    const options = rawOpts
      .map((opt) => (typeof opt === 'string' ? opt.trim() : String(opt?.label || opt?.text || opt?.value || '').trim()))
      .filter(Boolean)
      .slice(0, 8);
    if (!question || options.length < 2) continue;
    out.push({
      question: question.slice(0, 280),
      options: options.map((o) => o.slice(0, 140)),
      is_multi_select: Boolean(q.is_multi_select || q.isMultiSelect || q.multiSelect),
      source: q.source === 'parsed' ? 'parsed' : 'tool'
    });
  }
  return out.slice(0, 6);
}

function stripMarkdownDecor(line) {
  return String(line || '')
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function isQuestionIntentText(text) {
  const s = String(text || '').toLowerCase();
  if (/[?？]/.test(s)) return true;
  return /\b(chọn|lựa chọn|bạn muốn|muốn chọn|hướng nào|cách nào|option|choose|select|prefer|which one|which approach|pick one|trả lời|reply)\b/i.test(s);
}

function isMultiSelectHint(text) {
  return /\b(nhiều lựa chọn|chọn nhiều|multi[- ]?select|all that apply|nhiều đáp án|có thể chọn nhiều)\b/i.test(String(text || ''));
}

/**
 * Extracts explicit multiple-choice questions from markdown text when `ask_question`
 * tool metadata wasn't captured directly (e.g., `/grill-me` running in headless `-p` mode).
 */
export function parseInteractiveQuestionsFromText(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw || raw.length < 20) return [];

  // Strip fenced code blocks so numbered lines inside code aren't mistaken for options
  const withoutCode = raw.replace(/```[\s\S]*?```/g, '');
  const lines = withoutCode.split('\n').map((l) => l.trim());

  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const optMatch = line.match(/^(?:(?:[-*•]\s*)?(?:(\d{1,2})[.)]|([A-Ha-h])[.)]|\[[ xX]\])\s+)(.+)$/);
    if (!optMatch) {
      i += 1;
      continue;
    }

    // Collect contiguous option lines
    const startIdx = i;
    const options = [];
    while (i < lines.length) {
      const cur = lines[i];
      if (!cur) {
        // Allow single blank line between options if next line continues the same list
        const next = lines[i + 1] || '';
        if (/^(?:(?:[-*•]\s*)?(?:\d{1,2}[.)]|[A-Ha-h][.)]|\[[ xX]\])\s+).+/.test(next)) {
          i += 1;
          continue;
        }
        break;
      }
      const m = cur.match(/^(?:(?:[-*•]\s*)?(?:(\d{1,2})[.)]|([A-Ha-h])[.)]|\[[ xX]\])\s+)(.+)$/);
      if (!m) break;
      const optText = stripMarkdownDecor(m[3]);
      if (optText) options.push(optText);
      i += 1;
    }

    if (options.length < 2 || options.length > 8) continue;
    // Reject prose paragraphs disguised as lists
    const avgLen = options.reduce((sum, o) => sum + o.length, 0) / options.length;
    if (avgLen > 150 || options.some((o) => o.length > 220)) continue;

    // Find nearest preceding non-empty heading/question line (within 4 lines)
    let questionLine = '';
    for (let k = startIdx - 1; k >= Math.max(0, startIdx - 4); k -= 1) {
      if (lines[k]) {
        questionLine = stripMarkdownDecor(lines[k]);
        break;
      }
    }

    // Look ahead 2 lines for a trailing question ("Bạn muốn chọn cách nào?")
    let trailingLine = '';
    for (let k = i; k < Math.min(lines.length, i + 3); k += 1) {
      if (lines[k]) {
        trailingLine = stripMarkdownDecor(lines[k]);
        break;
      }
    }

    const combinedContext = `${questionLine}\n${trailingLine}`;
    const hasRecommendedTag = options.some((o) => /\(recommended\)|\(khuyên dùng\)|\(đề xuất\)/i.test(o));
    if (!isQuestionIntentText(combinedContext) && !hasRecommendedTag) continue;

    const question = (questionLine && isQuestionIntentText(questionLine))
      ? questionLine
      : (trailingLine && isQuestionIntentText(trailingLine))
        ? trailingLine
        : questionLine || 'Bạn chọn phương án nào?';

    blocks.push({
      question: question.slice(0, 280),
      options: options.map((o) => o.slice(0, 140)),
      is_multi_select: isMultiSelectHint(combinedContext),
      source: 'parsed'
    });
  }

  return blocks.slice(0, 6);
}

export function extractInteractiveQuestions(finalText, capturedQuestions = []) {
  const nativeQs = normalizeQuestions(capturedQuestions);
  if (nativeQs.length > 0) return nativeQs;
  return parseInteractiveQuestionsFromText(finalText);
}

export function formatAnswersForAgent(questions, answers) {
  if (!Array.isArray(questions) || questions.length === 0) return '';
  if (questions.length === 1) {
    const val = answers[0];
    if (Array.isArray(val)) return `Tôi chọn: ${val.join('; ')}`;
    return `Tôi chọn: ${String(val || '').trim()}`;
  }
  const lines = ['Các lựa chọn của tôi:'];
  questions.forEach((q, idx) => {
    const val = answers[idx];
    const formatted = Array.isArray(val) ? val.join('; ') : String(val || '').trim();
    lines.push(`${idx + 1}. ${q.question}\n   → ${formatted}`);
  });
  return lines.join('\n');
}
