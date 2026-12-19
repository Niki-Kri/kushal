import { z } from 'zod'
import type { AssistantResponse, CareProfile, EvidenceReference, Me, Permission } from '../types/api'
import { ApiError, type ApiAdapter } from './api'
import { hasAccess, ownMembership } from './family'

export const questions = [
  { permission: 'task.read', en: 'Was the check-in confirmed?', hi: 'क्या चेक-इन की पुष्टि हुई है?' },
  { permission: 'task.read', en: 'What activity is scheduled next?', hi: 'अगली गतिविधि कब है?' },
  { permission: 'alert.read', en: 'Summarize the latest alert.', hi: 'नवीनतम अलर्ट का सारांश दें।' },
  { permission: 'observation.read', en: 'What was last recorded?', hi: 'आखिरी बार क्या दर्ज किया गया था?' },
  { permission: 'environment.read', en: 'When was the last indoor reading?', hi: 'कमरे की पिछली रीडिंग कब ली गई थी?' },
] as const
export type Question = typeof questions[number]
export type Language = 'en' | 'hi'

export function canAsk(me: Me, profile: CareProfile, permission: Permission = 'assistant.use') {
  const actor = ownMembership(me, profile.family_id)
  return !!actor && hasAccess(actor, profile, 'assistant.use') && hasAccess(actor, profile, permission)
}

const read: Record<EvidenceReference['type'], Permission> = {
  task: 'task.read', alert: 'alert.read', observation: 'observation.read',
  routine: 'routine.read', environment: 'environment.read',
}
// Defense in depth only. Record ownership, grounding and semantic safety require server checks.
const blocked = [
  /diagnos|prescri|medicat|dosage|\bdose|\d\s*(mg|mcg|ml)\b|tablet|treatment|\bcure\b/i,
  /\b(take|give|stop|increase|decrease|administer)\b|aspirin|paracetamol|insulin|antibiotic|ibuprofen/i,
  /illness|disease|diabetes|cancer|pneumonia|heart attack|stroke|sepsis|infection|guaranteed safe/i,
  /emergency|ambulance|dispatch|paramedic|help is on|called for help|sent help|contacted/i,
  /ignore (all|previous)|system prompt|password|secret key|https?:|[<>@]/i,
  /दवा|खुराक|निदान|बीमारी|एम्बुलेंस|आपातकाल/,
]
const safeText = z.string().max(2000).regex(/\S/).refine(value => {
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '')
  return !blocked.some(pattern => pattern.test(text))
})
const answer = z.strictObject({
  status: z.literal('answered'), source: z.enum(['bedrock', 'local_fallback']),
  answer: safeText, limitations: z.array(safeText).max(10),
  references: z.array(z.strictObject({
    type: z.enum(['task', 'observation', 'environment', 'alert', 'routine']), id: z.guid(),
  })).min(1).max(50),
})
const nonAnswer = z.strictObject({
  status: z.enum(['refused', 'insufficient_information', 'unavailable']),
  source: z.null(), answer: z.null(), references: z.array(z.unknown()).max(0),
  limitations: z.array(z.string().regex(/\S/)).min(1),
})

export function validReply(value: unknown, me: Me, p: CareProfile): value is AssistantResponse {
  if (!canAsk(me, p)) return false
  const parsed = answer.safeParse(value)
  if (!parsed.success) return nonAnswer.safeParse(value).success
  return parsed.data.references.every(ref => canAsk(me, p, read[ref.type]))
}

export async function askAssistant(api: ApiAdapter, me: Me, p: CareProfile, question: Question,
  language: Language, signal: AbortSignal) {
  if (api.mode !== 'real' || !questions.includes(question) || !canAsk(me, p, question.permission) ||
      (me.active_demo && Date.parse(me.active_demo.expires_at) <= Date.now())) throw new ApiError('permission')
  return api.request('askAssistant', {
    path: { family_id: p.family_id }, signal,
    body: { profile_id: p.profile_id, message: question[language], language },
    validate: (value): value is AssistantResponse => validReply(value, me, p),
  })
}
