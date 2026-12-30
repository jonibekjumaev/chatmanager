import type { AgentConfig, AgentConfigInput } from '@/lib/types';

export const MAX_SCRIPT = 6000;
export const AUTO_RETURN_MIN = 5;
export const AUTO_RETURN_MAX = 1440;
export const emptyConfig = (): AgentConfigInput => ({
  businessName: '',
  tone: null,
  languages: ['uz', 'ru'],
  rules: [],
  handoffConditions: [],
  workingHours: null,
  script: null,
  forbidden: [],
  autoReturnMinutes: null,
});

export function fromServer(c: AgentConfig | null | undefined): AgentConfigInput {
  if (!c) return emptyConfig();
  const { version: _v, ...rest } = c;
  void _v;
  return {
    ...rest,
    languages: rest.languages ?? emptyConfig().languages,
    rules: rest.rules ?? [],
    handoffConditions: rest.handoffConditions ?? [],
    forbidden: rest.forbidden ?? [],
  };
}

/** Trim and drop empty list lines, the way the server will, so "dirty" means a real change. */
export function normalize(c: AgentConfigInput): AgentConfigInput {
  const t = (s: string | null) => (s?.trim() ? s.trim() : null);
  return {
    businessName: c.businessName.trim(),
    tone: t(c.tone),
    languages: [...(c.languages ?? [])].sort() as AgentConfigInput['languages'],
    rules: (c.rules ?? []).map((r) => r.trim()).filter(Boolean),
    handoffConditions: (c.handoffConditions ?? []).map((r) => r.trim()).filter(Boolean),
    workingHours: t(c.workingHours),
    script: t(c.script),
    forbidden: (c.forbidden ?? []).map((r) => r.trim()).filter(Boolean),
    autoReturnMinutes: c.autoReturnMinutes ?? null,
  };
}

export const isDirty = (draft: AgentConfigInput, saved: AgentConfigInput) =>
  JSON.stringify(normalize(draft)) !== JSON.stringify(normalize(saved));

export function validate(c: AgentConfigInput): string | null {
  const n = normalize(c);
  if (!n.businessName) return 'Do‘kon nomini kiriting';
  if (n.businessName.length > 100) return 'Do‘kon nomi 100 belgidan oshmasin';
  if (n.languages.length === 0) return 'Kamida bitta tilni tanlang';
  if ((n.script?.length ?? 0) > MAX_SCRIPT) return `Script ${MAX_SCRIPT} belgidan oshmasin`;
  if (n.forbidden.length > 30) return '“Nima demaslik” ro‘yxati 30 tadan oshmasin';
  if (n.rules.length > 30) return 'Qoidalar 30 tadan oshmasin';
  if (n.handoffConditions.length > 20) return 'Operatorga o‘tkazish shartlari 20 tadan oshmasin';
  if ([...n.rules, ...n.handoffConditions, ...n.forbidden].some((r) => r.length > 300)) return 'Har bir qoida 300 belgidan oshmasin';
  const m = n.autoReturnMinutes;
  if (m !== null && (!Number.isInteger(m) || m < AUTO_RETURN_MIN || m > AUTO_RETURN_MAX)) {
    return `Avtomatik qaytarish ${AUTO_RETURN_MIN} daqiqadan ${AUTO_RETURN_MAX} daqiqagacha (24 soat) bo‘lsin`;
  }
  return null;
}
