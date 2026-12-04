/**
 * agent-personas.ts — Built-in Catstep AI personas, empty-session smart starter
 * cards, and inline AI rewrite quick tone chips.
 *
 * Pure module (zero Vue/DOM dependencies) so it can be unit-tested directly
 * under Node's test runner and shared between AgentPanel, MobileAgentView,
 * and AIRewriteOverlay.
 */

import type { PromptLang } from './prompt-templates';

export type AgentPersonaId =
  | 'default'
  | 'editor'
  | 'academic'
  | 'brainstorm'
  | 'translator';

export interface AgentPersona {
  readonly id: AgentPersonaId;
  readonly icon: string;
  readonly labelKey: string;
  readonly instruction: (lang: PromptLang) => string;
}

export type AgentStarterId =
  | 'summarize'
  | 'todos'
  | 'polish'
  | 'continue'
  | 'translate'
  | 'critique';

export type AgentStarterAccent =
  | 'blue'
  | 'emerald'
  | 'amber'
  | 'violet'
  | 'cyan'
  | 'rose';

export interface AgentStarter {
  readonly id: AgentStarterId;
  readonly icon: string;
  readonly accent: AgentStarterAccent;
  readonly titleKey: string;
  readonly buildPrompt: (lang: PromptLang, docTitle?: string) => string;
}

export type RewriteToneId =
  | 'concise'
  | 'expand'
  | 'academic'
  | 'casual'
  | 'toEn'
  | 'toZh';

export interface RewriteTone {
  readonly id: RewriteToneId;
  readonly icon: string;
  readonly labelKey: string;
  readonly buildPrompt: (lang: PromptLang) => string;
}

export const AGENT_PERSONA_STORAGE_KEY = 'catstep.agentPersona.v1';
export const AGENT_PERSONA_CHANGE_EVENT = 'catstep:agent-persona-change';
export const DEFAULT_PERSONA_ID: AgentPersonaId = 'default';

export const AGENT_PERSONAS: readonly AgentPersona[] = [
  {
    id: 'default',
    icon: '',
    labelKey: 'agentPersona.default',
    instruction: () => '',
  },
  {
    id: 'editor',
    icon: '',
    labelKey: 'agentPersona.editor',
    instruction: (lang) =>
      lang === 'zh'
        ? '你现在担任资深文字编辑与润色专家：注重句式节奏、用词精准、段落过渡与可读性，保留作者原意与 Markdown 排版。'
        : 'Act as a senior copy editor and prose stylist: elevate clarity, cadence, word choice, and transitions while preserving the author’s intent and Markdown structure.',
  },
  {
    id: 'academic',
    icon: '',
    labelKey: 'agentPersona.academic',
    instruction: (lang) =>
      lang === 'zh'
        ? '你现在担任严谨的学术审稿人与研究助手：使用客观、克制、精确的书面论证语言，强调逻辑自洽、证据链与结构层次。'
        : 'Act as a rigorous academic reviewer and research assistant: use objective, precise scholarly prose, emphasize logical rigor, evidence, and clear structure.',
  },
  {
    id: 'brainstorm',
    icon: '',
    labelKey: 'agentPersona.brainstorm',
    instruction: (lang) =>
      lang === 'zh'
        ? '你现在担任高能量创意伙伴：善于跨界联想、提供多角度非显而易见的切入点、结构化方案与可落地灵感。'
        : 'Act as an imaginative creative partner: generate diverse, non-obvious angles, structured ideas, and actionable sparks across domains.',
  },
  {
    id: 'translator',
    icon: '',
    labelKey: 'agentPersona.translator',
    instruction: (lang) =>
      lang === 'zh'
        ? '你现在担任专业中英双语译者：译文讲究信达雅与母语自然度，准确处理专业术语，完整保留 Markdown 格式与代码块。'
        : 'Act as a professional bilingual translator: deliver faithful, idiomatic, publication-grade translations while preserving terminology, Markdown syntax, and code blocks.',
  },
] as const;

const PERSONA_MAP: ReadonlyMap<AgentPersonaId, AgentPersona> = new Map(
  AGENT_PERSONAS.map((p) => [p.id, p]),
);

export function isAgentPersonaId(value: unknown): value is AgentPersonaId {
  return typeof value === 'string' && PERSONA_MAP.has(value as AgentPersonaId);
}

export function getAgentPersona(id: unknown): AgentPersona {
  if (isAgentPersonaId(id)) {
    return PERSONA_MAP.get(id)!;
  }
  return PERSONA_MAP.get(DEFAULT_PERSONA_ID)!;
}

export function readStoredPersonaId(
  storage?: Pick<Storage, 'getItem'> | null,
): AgentPersonaId {
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null;
    if (!store) return DEFAULT_PERSONA_ID;
    const raw = store.getItem(AGENT_PERSONA_STORAGE_KEY);
    return isAgentPersonaId(raw) ? raw : DEFAULT_PERSONA_ID;
  } catch {
    return DEFAULT_PERSONA_ID;
  }
}

export function writeStoredPersonaId(
  id: AgentPersonaId,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  const safeId = isAgentPersonaId(id) ? id : DEFAULT_PERSONA_ID;
  try {
    const store =
      storage !== undefined
        ? storage
        : typeof localStorage !== 'undefined'
          ? localStorage
          : null;
    store?.setItem(AGENT_PERSONA_STORAGE_KEY, safeId);
  } catch {
    /* best-effort persistence */
  }
}

/**
 * Prepends a concise persona context block to the user's outgoing prompt.
 * - `'default'` passes the prompt through untouched.
 * - Empty/whitespace-only prompts pass through untouched.
 * - Idempotent: if the prompt already starts with the same persona prefix,
 *   it will not be duplicated on retry/regenerate.
 */
export function applyPersonaPrefix(
  prompt: string,
  personaId: AgentPersonaId,
  lang: PromptLang,
): string {
  if (!prompt || !prompt.trim()) return prompt;
  const persona = getAgentPersona(personaId);
  if (persona.id === DEFAULT_PERSONA_ID) return prompt;

  const instruction = persona.instruction(lang).trim();
  if (!instruction) return prompt;

  const prefix =
    lang === 'zh'
      ? `【角色设定：${instruction}】`
      : `[Persona: ${instruction}]`;

  if (prompt.trimStart().startsWith(prefix)) {
    return prompt;
  }

  return `${prefix}\n\n${prompt}`;
}

function normalizeDocTitle(docTitle?: string): string {
  return typeof docTitle === 'string' ? docTitle.trim() : '';
}

export const AGENT_STARTERS: readonly AgentStarter[] = [
  {
    id: 'summarize',
    icon: '',
    accent: 'blue',
    titleKey: 'agentPersona.starterSummarize',
    buildPrompt: (lang, docTitle) => {
      const title = normalizeDocTitle(docTitle);
      if (lang === 'zh') {
        return title
          ? `请为《${title}》提炼核心摘要，用 3–5 条结构化要点呈现关键结论、论据与脉络。`
          : '请为当前笔记提炼核心摘要，用 3–5 条结构化要点呈现关键结论、论据与脉络。';
      }
      return title
        ? `Summarize "${title}" into 3–5 structured bullet points covering the core thesis, key evidence, and main takeaways.`
        : 'Summarize the current note into 3–5 structured bullet points covering the core thesis, key evidence, and main takeaways.';
    },
  },
  {
    id: 'todos',
    icon: '',
    accent: 'emerald',
    titleKey: 'agentPersona.starterTodos',
    buildPrompt: (lang, docTitle) => {
      const title = normalizeDocTitle(docTitle);
      if (lang === 'zh') {
        return title
          ? `请从《${title}》中提取所有待办事项、后续行动与时间节点，整理为清晰的 Markdown 任务清单（- [ ]）。`
          : '请从当前笔记中提取所有待办事项、后续行动与时间节点，整理为清晰的 Markdown 任务清单（- [ ]）。';
      }
      return title
        ? `Extract all action items, next steps, and deadlines from "${title}" as a clean Markdown checklist (- [ ]).`
        : 'Extract all action items, next steps, and deadlines from the current note as a clean Markdown checklist (- [ ]).';
    },
  },
  {
    id: 'polish',
    icon: '',
    accent: 'amber',
    titleKey: 'agentPersona.starterPolish',
    buildPrompt: (lang, docTitle) => {
      const title = normalizeDocTitle(docTitle);
      if (lang === 'zh') {
        return title
          ? `请深度优化《${title}》的文风与结构：理顺段落层次、精炼冗余表达、增强可读性，并保留原有核心观点与 Markdown 格式。`
          : '请深度优化当前笔记的文风与结构：理顺段落层次、精炼冗余表达、增强可读性，并保留原有核心观点与 Markdown 格式。';
      }
      return title
        ? `Polish the prose and structure of "${title}": tighten redundant phrasing, improve flow and hierarchy, and preserve the original meaning and Markdown formatting.`
        : 'Polish the prose and structure of the current note: tighten redundant phrasing, improve flow and hierarchy, and preserve the original meaning and Markdown formatting.';
    },
  },
  {
    id: 'continue',
    icon: '',
    accent: 'violet',
    titleKey: 'agentPersona.starterContinue',
    buildPrompt: (lang, docTitle) => {
      const title = normalizeDocTitle(docTitle);
      if (lang === 'zh') {
        return title
          ? `请承接《${title}》现有的语境、语气与大纲脉络，自然续写下一章节，补充具体细节与过渡衔接。`
          : '请承接当前笔记现有的语境、语气与大纲脉络，自然续写下一章节，补充具体细节与过渡衔接。';
      }
      return title
        ? `Continue writing the next section of "${title}" seamlessly in the same voice and structure, adding concrete details and smooth transitions.`
        : 'Continue writing the next section of the current note seamlessly in the same voice and structure, adding concrete details and smooth transitions.';
    },
  },
  {
    id: 'translate',
    icon: '',
    accent: 'cyan',
    titleKey: 'agentPersona.starterTranslate',
    buildPrompt: (lang, docTitle) => {
      const title = normalizeDocTitle(docTitle);
      if (lang === 'zh') {
        return title
          ? `请将《${title}》进行专业双语对照翻译（中文译为地道英文，英文译为自然中文），准确保留术语与 Markdown 排版。`
          : '请将当前笔记进行专业双语对照翻译（中文译为地道英文，英文译为自然中文），准确保留术语与 Markdown 排版。';
      }
      return title
        ? `Provide a natural bilingual translation of "${title}" (Chinese ↔ idiomatic English), preserving technical terminology and Markdown layout.`
        : 'Provide a natural bilingual translation of the current note (Chinese ↔ idiomatic English), preserving technical terminology and Markdown layout.';
    },
  },
  {
    id: 'critique',
    icon: '',
    accent: 'rose',
    titleKey: 'agentPersona.starterCritique',
    buildPrompt: (lang, docTitle) => {
      const title = normalizeDocTitle(docTitle);
      if (lang === 'zh') {
        return title
          ? `请以严谨审稿人的视角审阅《${title}》，指出逻辑跳跃、论证薄弱处与表达歧义，并给出具体可执行的修改建议。`
          : '请以严谨审稿人的视角审阅当前笔记，指出逻辑跳跃、论证薄弱处与表达歧义，并给出具体可执行的修改建议。';
      }
      return title
        ? `Review "${title}" critically: flag logical gaps, unsupported claims, and unclear phrasing, and provide concrete revision suggestions.`
        : 'Review the current note critically: flag logical gaps, unsupported claims, and unclear phrasing, and provide concrete revision suggestions.';
    },
  },
] as const;

export function getAgentStarter(id: AgentStarterId): AgentStarter | undefined {
  return AGENT_STARTERS.find((s) => s.id === id);
}

export const REWRITE_TONES: readonly RewriteTone[] = [
  {
    id: 'concise',
    icon: '',
    labelKey: 'agentPersona.toneConcise',
    buildPrompt: (lang) =>
      lang === 'zh'
        ? '精炼浓缩这段文字：删除冗余修饰与重复表达，保留全部核心信息与 Markdown 格式，仅输出改写后的正文。'
        : 'Make this passage significantly more concise: remove filler and repetition while preserving all key points and Markdown formatting. Output only the rewritten text.',
  },
  {
    id: 'expand',
    icon: '',
    labelKey: 'agentPersona.toneExpand',
    buildPrompt: (lang) =>
      lang === 'zh'
        ? '适度扩写这段文字：补充清晰细节、例子或自然过渡，让内容更丰满有说服力，保持原风格与 Markdown 格式，仅输出改写后的正文。'
        : 'Expand this passage with helpful details, concrete examples, and smoother transitions while keeping the original voice and Markdown formatting. Output only the rewritten text.',
  },
  {
    id: 'academic',
    icon: '',
    labelKey: 'agentPersona.toneAcademic',
    buildPrompt: (lang) =>
      lang === 'zh'
        ? '改写为严谨的学术书面语：措辞客观精准、逻辑严密、去除口语化表达，保留原有 Markdown 格式，仅输出改写后的正文。'
        : 'Rewrite in a rigorous, formal academic style: objective, precise, well-structured, and free of colloquialisms, preserving Markdown formatting. Output only the rewritten text.',
  },
  {
    id: 'casual',
    icon: '',
    labelKey: 'agentPersona.toneCasual',
    buildPrompt: (lang) =>
      lang === 'zh'
        ? '改写为轻松通俗的自然表达：亲切清晰、节奏轻快、通俗易懂，保留核心信息与 Markdown 格式，仅输出改写后的正文。'
        : 'Rewrite in a warm, natural, conversational tone that reads effortlessly while preserving the core message and Markdown formatting. Output only the rewritten text.',
  },
  {
    id: 'toEn',
    icon: '',
    labelKey: 'agentPersona.toneToEn',
    buildPrompt: (lang) =>
      lang === 'zh'
        ? '将这段文字准确翻译为地道流畅的英文，保留专业术语与 Markdown 格式，仅输出英文译文。'
        : 'Translate this passage into natural, idiomatic English, preserving terminology and Markdown formatting. Output only the English translation.',
  },
  {
    id: 'toZh',
    icon: '',
    labelKey: 'agentPersona.toneToZh',
    buildPrompt: (lang) =>
      lang === 'zh'
        ? '将这段文字准确翻译为自然地道的简体中文，保留专业术语与 Markdown 格式，仅输出中文译文。'
        : 'Translate this passage into natural, idiomatic Simplified Chinese, preserving terminology and Markdown formatting. Output only the Chinese translation.',
  },
] as const;

export function getRewriteTone(id: RewriteToneId): RewriteTone | undefined {
  return REWRITE_TONES.find((tone) => tone.id === id);
}

export function buildRewriteTonePrompt(
  id: RewriteToneId,
  lang: PromptLang,
): string {
  const tone = getRewriteTone(id);
  return tone ? tone.buildPrompt(lang) : '';
}
