import { useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { AssistantView } from '../pages/AssistantPage'
import { fictionalFixtures } from '../services/mock'
import { ApiError } from '../services/api'
import { questions } from '../services/assistant'

const cases = ['Shared records', 'Refused', 'Unavailable', 'Access denied', 'Empty', 'Loading', 'Error']
const fixture = fictionalFixtures.rahul

export function AssistantPreview() {
  const [example, change] = useState(cases[0])
  const navigate = useNavigate()
  const { pathname } = useLocation()
  if (pathname !== '/assistant') return <main className="p-gutter">
    <Button onClick={() => navigate('/assistant')}>Return to fictional preview</Button>
  </main>

  const ask: ComponentProps<typeof AssistantView>['ask'] = async (p, q, language, signal) => {
    await new Promise(resolve => setTimeout(resolve, 450))
    signal.throwIfAborted()
    if (example === 'Access denied') throw new ApiError('permission', 403)
    if (example === 'Error') throw new ApiError('response')
    if (example === 'Refused' || example === 'Unavailable') return {
      status: example === 'Refused' ? 'refused' : 'unavailable', answer: null, source: null,
      references: [], limitations: ['No answer available.'],
    }
    if (p.profile_id !== fixture.alertDetail.profile_id || q !== questions[0]) return fixture.insufficientHistory
    return language === 'hi' ? { ...fixture.assistant, answer: 'सुनीता के चेक-इन की पुष्टि दर्ज नहीं है।' } : fixture.assistant
  }
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional CareVoice preview · No AI requests</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => change(e.target.value)}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <AssistantView key={example} me={fixture.me} groups={fixture.families.items}
      profiles={example === 'Empty' || example === 'Loading' ? [] : fixture.profiles.items}
      loading={example === 'Loading'} familyId={fixture.families.items[0].family_id}
      choose={() => {}} logout={() => navigate('/closed')} ask={ask} />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/assistant']}><AssistantPreview /></MemoryRouter>,
  )
}
