import type { components, operations, paths } from './openapi.generated'

type Schemas = components['schemas']

// These describe wire data only. Authorization and redaction remain server decisions.
export type Health = Schemas['Health']
export type User = Schemas['User']
export type Me = Schemas['Me']
export type Subject = Schemas['Subject']
export type Role = Schemas['Role']
export type Permission = Schemas['Permission']
export type ProfileGrant = Schemas['ProfileGrant']
export type Membership = Schemas['Membership']
export type MembershipCreate = Schemas['MembershipCreate']
export type MembershipUpdate = Schemas['MembershipUpdate']
export type Family = Schemas['Family']
export type FamilyCreate = Schemas['FamilyCreate']
export type FamilyUpdate = Schemas['FamilyUpdate']

export type ProfileType = Schemas['ProfileType']
export type CareProfile = Schemas['CareProfile']
export type ProfileCreate = Schemas['ProfileCreate']
export type ProfileUpdate = Schemas['ProfileUpdate']
export type ProfilePatch = Schemas['ProfilePatch']
export type Consent = Schemas['Consent']
export type ConsentView = Schemas['ConsentView']
export type ConsentUpdate = Schemas['ConsentUpdate']
export type SharingLimit = Schemas['SharingLimit']
export type PendingRestoration = Schemas['PendingRestoration']
export type RestorationAuthorizationRequest = Schemas['RestorationAuthorizationRequest']
export type RestorationAuthorizationPatch = Schemas['RestorationAuthorizationPatch']
export type RestorationApplicationRequest = Schemas['RestorationApplicationRequest']
export type RestorationApplicationPatch = Schemas['RestorationApplicationPatch']

export type Routine = Schemas['Routine']
export type RoutineCreate = Schemas['RoutineCreate']
export type RoutineUpdate = Schemas['RoutineUpdate']
export type RoutineSummary = Schemas['RoutineSummary']
export type TaskStatus = Schemas['TaskStatus']
export type TaskOccurrence = Schemas['TaskOccurrence']
export type TaskComplete = Schemas['TaskComplete']
export type TaskSkip = Schemas['TaskSkip']
export type TaskActionHistoryEntry = Schemas['TaskActionHistoryEntry']
export type ExistingAssignment = Schemas['ExistingAssignment']
export type HumanActor = Schemas['HumanActor']

export type ObservationType = Schemas['ObservationType']
export type ActivityStepsFields = Schemas['ActivityStepsFields']
export type FeedingMlFields = Schemas['FeedingMlFields']
export type SleepMinutesFields = Schemas['SleepMinutesFields']

export type EnvironmentCreate = Schemas['EnvironmentCreate']
export type EnvironmentReading = Schemas['EnvironmentReading']
export type WeatherResult = Schemas['WeatherResult']
export type InsightMetric = Schemas['InsightMetric']
export type Insight = Schemas['Insight']
export type Insights = Schemas['Insights']
export type EvidenceReference = Schemas['EvidenceReference']
export type TimelineEvent = Schemas['TimelineEvent']
export type TimelineEventType = Schemas['TimelineEventType']

export type AlertStatus = Schemas['AlertStatus']
export type AlertReason = Schemas['AlertReason']
export type AlertSummary = Schemas['AlertSummary']
export type AlertDetail = Schemas['AlertDetail']
export type AlertAction = Schemas['AlertAction']
export type AlertActionHistoryEntry = Schemas['AlertActionHistoryEntry']
export type AlertAssignment = Schemas['AlertAssignment']
export type AssistantRequest = Schemas['AssistantRequest']

export type DemoSummary = Schemas['DemoSummary']
export type DemoSession = Schemas['DemoSession']
export type Scenario = Schemas['Scenario']
export type Simulate = Schemas['Simulate']
export type SimulationResult = Schemas['SimulationResult']
export type Reset = Schemas['Reset']

export type ResourceId = Schemas['ResourceId']
export type Instant = Schemas['Instant']
export type Timezone = Schemas['Timezone']
export type Cursor = Schemas['Cursor']
export type FamilyPage = Schemas['FamilyPage']
export type MembershipPage = Schemas['MembershipPage']
export type CareProfilePage = Schemas['CareProfilePage']
export type RoutinePage = Schemas['RoutinePage']
export type TaskOccurrencePage = Schemas['TaskOccurrencePage']
export type EnvironmentReadingPage = Schemas['EnvironmentReadingPage']
export type TimelineEventPage = Schemas['TimelineEventPage']
export type AlertSummaryPage = Schemas['AlertSummaryPage']
export type ErrorCode = Schemas['ErrorCode']
export type ErrorResponse = Schemas['ErrorResponse']

// Generator 7.13.0 emits unknown for these four required const: null fields.
type NullUnit<T> = T & { unit: null }
export type CheckInFields = NullUnit<Schemas['CheckInFields']>
export type FeedingEventFields = NullUnit<Schemas['FeedingEventFields']>
export type DiaperChangeFields = NullUnit<Schemas['DiaperChangeFields']>
export type CaregiverNoteFields = NullUnit<Schemas['CaregiverNoteFields']>

type UnitlessFields = CheckInFields | FeedingEventFields | DiaperChangeFields | CaregiverNoteFields

type RefineUnit<T> = T extends { observation_type: UnitlessFields['observation_type'] }
  ? NullUnit<T>
  : T

export type ObservationCreate = RefineUnit<Schemas['ObservationCreate']>
export type Observation = RefineUnit<Schemas['Observation']>
export type ObservationPage = Omit<Schemas['ObservationPage'], 'items'> & {
  items: Observation[]
}

// Validate nonblank text and evidence access at runtime.
type Assistant = Schemas['AssistantResponse']
type Limitation = Assistant['limitations'][number]
export type AssistantResponse =
  | (Assistant & {
      status: 'answered'
      answer: NonNullable<Assistant['answer']>
      source: NonNullable<Assistant['source']>
    })
  | {
      status: Exclude<Assistant['status'], 'answered'>
      answer: null
      source: null
      references: []
      limitations: [Limitation, ...Limitation[]]
    }

export type ApiPath = keyof paths
export type OperationId = keyof operations
export type PathParams<K extends OperationId> = operations[K]['parameters']['path']
export type QueryParams<K extends OperationId> = operations[K]['parameters']['query']
export type RequestHeaders<K extends OperationId> = operations[K]['parameters']['header']

type JsonBody<T> = T extends { content: { 'application/json': infer Body } } ? Body : never

export type RequestBody<K extends OperationId> = K extends 'createObservation'
  ? ObservationCreate
  : JsonBody<operations[K]['requestBody']>

type Responses<K extends OperationId> = operations[K]['responses']
type SuccessCode = 200 | 201 | 204
type SuccessBodies = {
  createObservation: Observation
  listObservations: ObservationPage
  askAssistant: AssistantResponse
}

export type SuccessBody<K extends OperationId> = K extends keyof SuccessBodies
  ? SuccessBodies[K]
  : 204 extends keyof Responses<K>
    ? void
    : JsonBody<Responses<K>[keyof Responses<K> & SuccessCode]>

export type ErrorStatus<K extends OperationId> = Exclude<keyof Responses<K>, SuccessCode>
export type ErrorBody<K extends OperationId, S extends ErrorStatus<K> = ErrorStatus<K>> =
  JsonBody<Responses<K>[S]>
