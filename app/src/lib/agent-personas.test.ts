import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AGENT_PERSONAS,
  AGENT_PERSONA_STORAGE_KEY,
  AGENT_STARTERS,
  DEFAULT_PERSONA_ID,
  REWRITE_TONES,
  applyPersonaPrefix,
  buildRewriteTonePrompt,
  getAgentPersona,
  getAgentStarter,
  getRewriteTone,
  isAgentPersonaId,
  readStoredPersonaId,
  writeStoredPersonaId,
  type AgentPersonaId,
  type AgentStarterId,
  type RewriteToneId,
} from './agent-personas.ts';

test('AGENT_PERSONAS exposes all 5 built-in personas with valid metadata', () => {
  const ids = AGENT_PERSONAS.map((p) => p.id);
  assert.deepEqual(ids, [
    'default',
    'editor',
    'academic',
    'brainstorm',
    'translator',
  ]);
  for (const persona of AGENT_PERSONAS) {
    assert.equal(persona.icon, '', `${persona.id} icon should be empty (no emoji)`);
    assert.equal(persona.labelKey, `agentPersona.${persona.id}`);
    if (persona.id === 'default') {
      assert.equal(persona.instruction('zh'), '');
      assert.equal(persona.instruction('en'), '');
    } else {
      assert.ok(persona.instruction('zh').length > 10, `${persona.id} zh instruction`);
      assert.ok(persona.instruction('en').length > 10, `${persona.id} en instruction`);
      assert.notEqual(persona.instruction('zh'), persona.instruction('en'));
    }
  }
});

test('isAgentPersonaId and getAgentPersona validate and fallback safely', () => {
  for (const id of ['default', 'editor', 'academic', 'brainstorm', 'translator'] as AgentPersonaId[]) {
    assert.equal(isAgentPersonaId(id), true);
    assert.equal(getAgentPersona(id).id, id);
  }
  assert.equal(isAgentPersonaId('unknown'), false);
  assert.equal(isAgentPersonaId(null), false);
  assert.equal(isAgentPersonaId(123), false);
  assert.equal(getAgentPersona('unknown').id, DEFAULT_PERSONA_ID);
  assert.equal(getAgentPersona(undefined).id, DEFAULT_PERSONA_ID);
});

test('applyPersonaPrefix passes default and blank prompts through unchanged', () => {
  assert.equal(applyPersonaPrefix('Hello world', 'default', 'en'), 'Hello world');
  assert.equal(applyPersonaPrefix('你好世界', 'default', 'zh'), '你好世界');
  assert.equal(applyPersonaPrefix('', 'editor', 'zh'), '');
  assert.equal(applyPersonaPrefix('   ', 'academic', 'en'), '   ');
});

test('applyPersonaPrefix prepends localized instruction and is idempotent', () => {
  const nonDefault: AgentPersonaId[] = ['editor', 'academic', 'brainstorm', 'translator'];
  for (const id of nonDefault) {
    const zhOut = applyPersonaPrefix('帮我润色这段话', id, 'zh');
    assert.ok(zhOut.startsWith('【角色设定：'), `${id} zh prefix`);
    assert.ok(zhOut.includes(getAgentPersona(id).instruction('zh')));
    assert.ok(zhOut.endsWith('\n\n帮我润色这段话'));
    // Idempotent on retry/regenerate
    assert.equal(applyPersonaPrefix(zhOut, id, 'zh'), zhOut);

    const enOut = applyPersonaPrefix('Polish this paragraph', id, 'en');
    assert.ok(enOut.startsWith('[Persona: '), `${id} en prefix`);
    assert.ok(enOut.includes(getAgentPersona(id).instruction('en')));
    assert.ok(enOut.endsWith('\n\nPolish this paragraph'));
    assert.equal(applyPersonaPrefix(enOut, id, 'en'), enOut);
  }
});

test('readStoredPersonaId and writeStoredPersonaId persist and handle errors safely', () => {
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  assert.equal(readStoredPersonaId(mockStorage), 'default');
  writeStoredPersonaId('academic', mockStorage);
  assert.equal(map.get(AGENT_PERSONA_STORAGE_KEY), 'academic');
  assert.equal(readStoredPersonaId(mockStorage), 'academic');

  // Corrupt storage value falls back to default
  map.set(AGENT_PERSONA_STORAGE_KEY, 'corrupt-value');
  assert.equal(readStoredPersonaId(mockStorage), 'default');

  // Throwing storage does not crash
  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('quota');
    },
  };
  assert.equal(readStoredPersonaId(throwingStorage), 'default');
  assert.doesNotThrow(() => writeStoredPersonaId('editor', throwingStorage));
  assert.equal(readStoredPersonaId(null), 'default');
});

test('AGENT_STARTERS exposes all 6 smart starter cards with zh/en doc-aware prompts', () => {
  const expectedIds: AgentStarterId[] = [
    'summarize',
    'todos',
    'polish',
    'continue',
    'translate',
    'critique',
  ];
  assert.deepEqual(
    AGENT_STARTERS.map((s) => s.id),
    expectedIds,
  );

  for (const id of expectedIds) {
    const starter = getAgentStarter(id);
    assert.ok(starter, `starter ${id} should exist`);
    assert.equal(starter.icon, '');
    assert.ok(starter.titleKey.startsWith('agentPersona.starter'));

    const zhNoDoc = starter.buildPrompt('zh');
    const zhWithDoc = starter.buildPrompt('zh', '项目复盘.md');
    const zhWhitespaceDoc = starter.buildPrompt('zh', '   ');
    assert.ok(zhNoDoc.length > 10);
    assert.ok(zhWithDoc.includes('《项目复盘.md》'), `${id} zh includes docTitle`);
    assert.equal(zhWhitespaceDoc, zhNoDoc);

    const enNoDoc = starter.buildPrompt('en');
    const enWithDoc = starter.buildPrompt('en', 'Roadmap.md');
    const enWhitespaceDoc = starter.buildPrompt('en', '  ');
    assert.ok(enNoDoc.length > 10);
    assert.ok(enWithDoc.includes('"Roadmap.md"'), `${id} en includes docTitle`);
    assert.equal(enWhitespaceDoc, enNoDoc);
    assert.notEqual(zhNoDoc, enNoDoc);
  }
});

test('REWRITE_TONES exposes all 6 quick tone chips with bilingual rewrite instructions', () => {
  const expectedIds: RewriteToneId[] = [
    'concise',
    'expand',
    'academic',
    'casual',
    'toEn',
    'toZh',
  ];
  assert.deepEqual(
    REWRITE_TONES.map((t) => t.id),
    expectedIds,
  );

  for (const id of expectedIds) {
    const tone = getRewriteTone(id);
    assert.ok(tone, `tone ${id} should exist`);
    assert.equal(tone.icon, '');
    assert.ok(tone.labelKey.startsWith('agentPersona.tone'));

    const zhPrompt = buildRewriteTonePrompt(id, 'zh');
    const enPrompt = buildRewriteTonePrompt(id, 'en');
    assert.ok(zhPrompt.length > 15, `${id} zh prompt`);
    assert.ok(enPrompt.length > 15, `${id} en prompt`);
    assert.notEqual(zhPrompt, enPrompt);
    assert.equal(zhPrompt, tone.buildPrompt('zh'));
    assert.equal(enPrompt, tone.buildPrompt('en'));
  }

  assert.equal(buildRewriteTonePrompt('nonexistent' as RewriteToneId, 'en'), '');
});
