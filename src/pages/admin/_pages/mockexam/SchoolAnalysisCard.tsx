// 학교 기준 AI 분석 카드 — 비커스 기출 분석 화면과 같은 모양
//   진행 화면(LiveInterview)의 오른쪽 AI 피드백과 결과 확인 화면(MockInterview)이 같이 쓴다.
//   데이터: 엣지 함수 mock-school-analyze 결과 → high_mock_exam_questions.ai_feedback.school 에 저장
//
//   순서: 답변 정합성(레이더) → 사유하는 질문 → AI 종합 분석 → 강점 포인트 → 개선 포인트
//         → 진로 컨셉 → 평가요소 분포 → 답변 구조 · 연습 답변

import { useRef } from 'react'
import { supabase } from '@/lib/supabase'

export interface SchoolAnalysis {
  evalCriteria?: string
  scores?: { label: string; score: number; max: number; desc?: string }[]
  total?: { score: number; max: number; percent: number }
  summary?: string
  strengths?: string[]
  improvements?: string[]
  tailSuggestions?: string[]
  conceptCheck?: { isAligned: boolean; matchLevel: string; alignmentReason?: string; misalignment?: string; improvement?: string }
  distribution?: { factorCode: string; factorName: string; distribution: number; evidence?: string }[]
  structureComment?: string
  practiceAnswer?: string
  school?: {
    university: string; department?: string; tailStyle?: string | null
    hasMeta?: boolean; hasCriteria?: boolean; criteriaCount?: number
    profile?: { major?: string; reviews?: number; flow?: string; firstQ?: string; reliability?: string } | null
  }
}

// 답변 하나를 학교 기준으로 분석하고 ai_feedback.school 에 저장 — 두 화면이 같이 씀
export async function analyzeSchool(opts: {
  rowId: string
  university: string
  department?: string
  question: string
  answer: string
  questionType?: string
  studentId?: string
}): Promise<SchoolAnalysis> {
  const { data, error } = await supabase.functions.invoke('mock-school-analyze', {
    body: {
      university: opts.university, department: opts.department ?? '', question: opts.question,
      answer: opts.answer, questionType: opts.questionType ?? '', studentId: opts.studentId,
    },
  })
  if (error) throw error
  if (!data?.success || !data?.analysis) throw new Error(data?.error || '학교 기준 분석 실패')
  const analysis = data.analysis as SchoolAnalysis
  // 다른 피드백(말버릇·5항목)은 그대로 두고 school 만 넣음
  const { data: cur } = await supabase.from('high_mock_exam_questions').select('ai_feedback').eq('id', opts.rowId).maybeSingle()
  const { error: upErr } = await supabase.from('high_mock_exam_questions')
    .update({ ai_feedback: { ...(cur?.ai_feedback ?? {}), school: analysis } }).eq('id', opts.rowId)
  if (upErr) throw upErr
  return analysis
}

const GREEN = '#34D399'
const GREEN_LINE = '#10B981'

// 레이더 — 점수/만점 비율로 그림
function Radar({ items }: { items: { label: string; ratio: number }[] }) {
  const n = items.length
  if (n < 3) return null
  const size = 300, cx = size / 2, cy = size / 2 + 4, R = 84
  const pt = (i: number, r: number) => {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / n
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  }
  const poly = (r: (i: number) => number) => items.map((_, i) => pt(i, r(i)).join(',')).join(' ')
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="w-full max-w-[300px]" role="img" aria-label="답변 정합성 레이더">
      {[0.25, 0.5, 0.75, 1].map(k => (
        <polygon key={k} points={poly(() => R * k)} fill="none" stroke="#E2E8F0" strokeWidth={1} />
      ))}
      {items.map((_, i) => {
        const [x, y] = pt(i, R)
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke="#E2E8F0" strokeWidth={1} />
      })}
      <polygon points={poly(i => R * Math.max(0.04, Math.min(1, items[i].ratio)))} fill={GREEN} fillOpacity={0.35} stroke={GREEN_LINE} strokeWidth={1.5} />
      {items.map((it, i) => {
        const [x, y] = pt(i, R + 18)
        const anchor = Math.abs(x - cx) < 6 ? 'middle' : x > cx ? 'start' : 'end'
        return <text key={it.label} x={x} y={y + 4} textAnchor={anchor} fontSize={11} fill="#475569">{it.label}</text>
      })}
    </svg>
  )
}

function Card({ id, refs, children }: { id: string; refs: React.MutableRefObject<Record<string, HTMLElement | null>>; children: React.ReactNode }) {
  return (
    <section ref={el => { refs.current[id] = el }} className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col gap-3">
      {children}
    </section>
  )
}
function Title({ children, sub, badge, color = '#2563EB' }: { children: React.ReactNode; sub?: string; badge?: string; color?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="w-2 h-2 rounded-full" style={{ background: color }} />
        <span className="text-[16px] font-extrabold text-slate-900">{children}</span>
        {badge && <span className="text-[11.5px] font-bold px-2 py-0.5 rounded-md bg-blue-50 text-blue-600">{badge}</span>}
      </div>
      {sub && <div className="text-[12.5px] text-slate-400 pl-4">{sub}</div>}
    </div>
  )
}
const Quotes = ({ items }: { items?: string[] }) => (
  <div className="flex flex-col gap-2">
    {(items ?? []).map((t, i) => <div key={i} className="text-[13.5px] leading-[1.7] text-slate-700">“{t}”</div>)}
  </div>
)

export default function SchoolAnalysisCard({ a, loading, error, onRetry }: {
  a?: SchoolAnalysis | null
  loading?: boolean
  error?: string
  onRetry?: () => void
}) {
  const refs = useRef<Record<string, HTMLElement | null>>({})

  if (loading) {
    return <div className="rounded-xl bg-slate-50 px-4 py-3.5 text-[13px] text-slate-500">학교 기준으로 분석하고 있어요 · 20초쯤 걸려요</div>
  }
  if (error) {
    return (
      <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-[13px] text-red-700 flex items-center justify-between gap-2">
        <span>학교 기준 분석 실패 · {error}</span>
        {onRetry && <button onClick={onRetry} className="px-3 py-1.5 rounded-lg bg-white border border-red-200 font-bold">다시</button>}
      </div>
    )
  }
  if (!a) return null

  const scores = a.scores ?? []
  const chips = [
    ['radar', '답변 정합성(레이더)'],
    ['tail', '사유하는 질문'],
    ['summary', 'AI 종합 분석'],
    ['good', '강점 포인트'],
    ['bad', '개선 포인트'],
    ...(a.conceptCheck ? [['concept', '진로 컨셉']] : []),
    ...(a.distribution?.length ? [['dist', '평가요소 분포']] : []),
    ...(a.practiceAnswer ? [['practice', '연습 답변']] : []),
  ] as [string, string][]
  const go = (id: string) => refs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const lv = a.conceptCheck?.matchLevel
  const lvStyle = lv === '높음' ? 'bg-emerald-50 text-emerald-700' : lv === '보통' ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-600'

  return (
    <div className="flex flex-col gap-3">
      <div className="flex gap-1.5 flex-wrap">
        {chips.map(([id, label]) => (
          <button key={id} onClick={() => go(id)}
            className="h-7 px-2.5 rounded-full border border-blue-200 text-[11.5px] font-semibold text-blue-700 bg-white hover:bg-blue-50">
            {label}
          </button>
        ))}
      </div>

      {/* 이 분석의 근거 — 어떤 학교 데이터를 썼는지 */}
      {a.school && (
        <div className="rounded-xl bg-blue-50/70 border border-blue-100 px-4 py-3 flex flex-col gap-1.5 text-[12.5px] leading-[1.6] text-slate-700">
          <div className="font-bold text-blue-700">{a.school.university}{a.school.profile?.major ? ` ${a.school.profile.major}` : ''} 기준으로 분석했어요</div>
          {a.school.profile?.flow && (
            <div><b className="text-slate-900">실제 면접 순서</b> {a.school.profile.flow}
              <span className="text-slate-400"> · 면접 후기 {a.school.profile.reviews ?? '?'}명{a.school.profile.reliability ? ` · 신뢰도 ${a.school.profile.reliability}` : ''}</span></div>
          )}
          {a.school.tailStyle && <div><b className="text-slate-900">꼬리질문 스타일</b> {a.school.tailStyle}</div>}
          <div className="text-slate-500">
            {a.school.hasCriteria ? `학교 평가요소 ${a.school.criteriaCount ?? ''}개 반영` : '이 학교 평가요소 데이터가 없어 일반 평가요소로 분석'}
            {a.school.hasMeta ? ' · 면접관 관점 반영' : ''}
          </div>
        </div>
      )}

      {/* 답변 정합성 분석 */}
      <Card id="radar" refs={refs}>
        <div className="flex items-start justify-between gap-2">
          <Title badge={`${scores.length}축`} sub="답변을 이 학교의 핵심 평가 기준에 맞춰 다각도로 분석한 결과예요.">답변 정합성 분석</Title>
          {a.total && a.total.max > 0 && (
            <div className="text-right flex-shrink-0">
              <div className="text-[11px] text-slate-400">총점</div>
              <div className="text-[20px] font-extrabold text-slate-900 leading-tight">{a.total.score}<span className="text-[12px] text-slate-400 font-semibold"> / {a.total.max}</span></div>
            </div>
          )}
        </div>
        <div className="grid gap-4 items-center" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <div className="flex justify-center"><Radar items={scores.map(s => ({ label: s.label, ratio: s.max ? s.score / s.max : 0 }))} /></div>
          <div className="flex flex-col gap-3">
            {scores.map(s => (
              <div key={s.label} className="flex flex-col gap-1.5" title={s.desc}>
                <div className="flex justify-between text-[13px]">
                  <span className="text-slate-700">{s.label}</span>
                  <span className="text-slate-500">{s.score}<span className="text-slate-300"> / {s.max}</span></span>
                </div>
                <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden">
                  <div className="h-full rounded-full" style={{ width: `${s.max ? Math.round((s.score / s.max) * 100) : 0}%`, background: GREEN }} />
                </div>
                {s.desc && <div className="text-[11.5px] text-slate-400 leading-[1.5]">{s.desc}</div>}
              </div>
            ))}
          </div>
        </div>
      </Card>

      {/* 사유하는 질문 */}
      <Card id="tail" refs={refs}>
        <Title sub={a.school?.tailStyle ? `이 학교 꼬리질문 스타일: ${a.school.tailStyle}` : '이 답변에 이어서 물어볼 만한 질문이에요.'}>사유하는 질문</Title>
        <div className="flex flex-col gap-2">
          {(a.tailSuggestions ?? []).map((t, i) => (
            <div key={i} className="rounded-xl bg-blue-50 px-3.5 py-2.5 text-[13.5px] text-blue-900 leading-[1.6]">Q{i + 1}. {t}</div>
          ))}
        </div>
      </Card>

      {/* AI 종합 분석 */}
      <Card id="summary" refs={refs}>
        <Title sub="평가 관점에서 본 답변의 정합성과 개선 방향이에요.">AI 종합 분석</Title>
        {a.evalCriteria && (
          <div className="rounded-xl border border-slate-200 p-4 flex flex-col gap-1.5">
            <div className="text-[13px] font-extrabold text-slate-900">평가 기준 요약</div>
            <div className="text-[13px] leading-[1.75] text-slate-600">{a.evalCriteria}</div>
          </div>
        )}
        {a.summary && (
          <div className="rounded-xl bg-blue-50/60 p-4 flex flex-col gap-1.5">
            <div className="text-[13px] font-extrabold text-blue-800 flex items-center gap-1.5">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="M6 3h12v18l-6-4-6 4z" /></svg>
              평가 요약
            </div>
            <div className="text-[13px] leading-[1.75] text-slate-700">{a.summary}</div>
          </div>
        )}
      </Card>

      {/* 강점 · 개선 */}
      <Card id="good" refs={refs}>
        <div className="text-[14px] font-extrabold text-blue-700">강점 포인트</div>
        <Quotes items={a.strengths} />
      </Card>
      <Card id="bad" refs={refs}>
        <div className="text-[14px] font-extrabold text-red-500">개선 포인트</div>
        <Quotes items={a.improvements} />
      </Card>

      {/* 진로 컨셉 */}
      {a.conceptCheck && (
        <Card id="concept" refs={refs}>
          <div className="flex items-center justify-between gap-2">
            <Title sub="진로계열검사에서 정한 컨셉과 이 답변이 맞는지 봤어요.">진로 컨셉 일치</Title>
            <span className={`text-[12px] font-extrabold px-2.5 py-1 rounded-lg whitespace-nowrap flex-shrink-0 ${lvStyle}`}>{a.conceptCheck.isAligned ? '✓' : '✗'} {lv}</span>
          </div>
          {([['맞는 부분', a.conceptCheck.alignmentReason], ['어긋나거나 부족한 부분', a.conceptCheck.misalignment], ['보완 방법', a.conceptCheck.improvement]] as const)
            .filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="flex flex-col gap-1">
                <div className="text-[12.5px] font-bold text-slate-800">{k}</div>
                <div className="text-[13px] leading-[1.7] text-slate-600">{v}</div>
              </div>
            ))}
        </Card>
      )}

      {/* 평가요소 분포 */}
      {!!a.distribution?.length && (
        <Card id="dist" refs={refs}>
          <Title sub="이 답변이 어떤 평가요소에 힘이 실렸는지예요. (합계 100%)">평가요소 분포</Title>
          <div className="flex h-3 rounded-full overflow-hidden">
            {a.distribution.map((d, i) => (
              <div key={d.factorCode + i} style={{ width: `${d.distribution}%`, background: ['#2563EB', '#34D399', '#F59E0B', '#A78BFA', '#F472B6', '#94A3B8'][i % 6] }} />
            ))}
          </div>
          <div className="flex flex-col gap-2.5">
            {a.distribution.map((d, i) => (
              <div key={d.factorCode + i} className="flex gap-2.5">
                <span className="mt-1.5 w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: ['#2563EB', '#34D399', '#F59E0B', '#A78BFA', '#F472B6', '#94A3B8'][i % 6] }} />
                <div className="flex flex-col gap-0.5">
                  <div className="text-[13px] font-bold text-slate-800">{d.factorName} <span className="text-slate-400 font-semibold">{d.distribution}%</span></div>
                  {d.evidence && <div className="text-[12.5px] text-slate-500 leading-[1.6]">“{d.evidence}”</div>}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* 답변 구조 · 연습 답변 */}
      {(a.structureComment || a.practiceAnswer) && (
        <Card id="practice" refs={refs}>
          <Title sub="학생이 한 말만으로, 이 학교가 원하는 구조로 다시 정리했어요.">답변 구조 · 연습 답변</Title>
          {a.structureComment && <div className="text-[13px] leading-[1.75] text-slate-600">{a.structureComment}</div>}
          {a.practiceAnswer && (
            <div className="rounded-xl bg-emerald-50/70 border border-emerald-100 p-4 text-[13.5px] leading-[1.8] text-slate-800 whitespace-pre-wrap">{a.practiceAnswer}</div>
          )}
        </Card>
      )}
    </div>
  )
}