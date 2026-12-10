// 모의면접 종합 진단 — 면접 전체를 한 번에 본 결과 (엣지 함수 mock-overall-analyze)
//   현장 모의면접(LiveInterview) 끝 화면에서 쓰고, 나중에 학생 상세 · 학생 화면에서도 같이 쓴다.

const FIT: Record<string, { bg: string; color: string; border: string; label: string }> = {
  '맞음': { bg: '#EFF6FF', color: '#1D4ED8', border: '#BFDBFE', label: '진로와 답변이 맞아요' },
  '부분': { bg: '#F8FAFC', color: '#334155', border: '#CBD5E1', label: '일부만 맞아요' },
  '어긋남': { bg: '#FFF7ED', color: '#C2410C', border: '#FED7AA', label: '진로와 답변이 어긋나요' },
}
const VERDICT: Record<string, string> = {
  '좋음': 'bg-blue-100 text-blue-700',
  '보완': 'bg-slate-100 text-slate-700',
  '어긋남': 'bg-orange-100 text-orange-700',
}
const THEME_COLORS = ['#2563EB', '#60A5FA', '#94A3B8', '#F97316', '#CBD5E1']

const qsText = (qs?: number[]) => (qs && qs.length ? qs.map(n => `Q${n}`).join(' · ') : '')

export default function MockOverallReport({ data, name }: { data: any; name?: string }) {
  if (!data) return null
  const fit = FIT[data.fit?.level] ?? FIT['부분']
  const themes: any[] = data.themes ?? []
  const issues: any[] = data.issues ?? []
  const strengths: string[] = data.strengths ?? []
  const perQ: any[] = data.perQuestion ?? []
  const priorities: string[] = data.priorities ?? []

  return (
    <div className="flex flex-col gap-4 text-ink">
      {/* 핵심 진단 */}
      <div className="rounded-2xl bg-slate-900 text-white px-5 py-5 flex flex-col gap-2">
        <div className="text-[12.5px] font-semibold text-slate-300">
          {name ? `${name} · ` : ''}면접 전체 진단
          {data.basis?.university ? ` · ${data.basis.university} ${data.basis.department ?? ''}` : ''}
        </div>
        <div className="text-[20px] font-extrabold leading-snug">{data.headline || '종합 진단'}</div>
      </div>

      {/* 총평 */}
      {data.review && (
        <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-2">
          <div className="text-[14px] font-bold">총평</div>
          <p className="text-[14.5px] leading-7 text-slate-800 whitespace-pre-line">{data.review}</p>
        </section>
      )}

      {/* 진로 · 학과 일치 */}
      <section className="rounded-2xl px-5 py-4 flex flex-col gap-2"
        style={{ background: fit.bg, border: `1px solid ${fit.border}` }}>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="text-[14px] font-bold" style={{ color: fit.color }}>진로 · 지원 학과와 답변</div>
          <span className="text-[12px] font-bold px-2 py-0.5 rounded-md bg-white" style={{ color: fit.color }}>
            {data.fit?.level ?? '부분'} · {fit.label}
          </span>
        </div>
        {data.statedGoal && (
          <div className="text-[13px] text-slate-700">학생이 말한 진로 · 목표: <b>{data.statedGoal}</b></div>
        )}
        {data.fit?.summary && <p className="text-[14px] leading-6 text-slate-800">{data.fit.summary}</p>}
      </section>

      {/* 답변들이 실제로 한 이야기 */}
      {themes.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-3">
          <div className="text-[14px] font-bold">답변들이 실제로 한 이야기</div>
          <div className="flex h-3 rounded-full overflow-hidden bg-slate-100" aria-hidden="true">
            {themes.map((t, i) => (
              <div key={i} style={{ width: `${t.share}%`, background: THEME_COLORS[i % THEME_COLORS.length] }} />
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            {themes.map((t, i) => (
              <div key={i} className="flex items-center gap-2 text-[13.5px]">
                <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: THEME_COLORS[i % THEME_COLORS.length] }} />
                <span className="font-semibold">{t.label}</span>
                <span className="text-slate-500">{t.share}%</span>
                {t.qs?.length > 0 && <span className="text-[12px] text-slate-400">{qsText(t.qs)}</span>}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 반복되는 문제 · 잘한 점 */}
      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        {issues.length > 0 && (
          <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-3">
            <div className="text-[14px] font-bold">여러 답변에서 반복되는 문제</div>
            {issues.map((x, i) => (
              <div key={i} className="flex flex-col gap-0.5">
                <div className="text-[14px] font-bold text-orange-700">{x.title}</div>
                <div className="text-[13.5px] leading-6 text-slate-700">{x.detail}</div>
                {x.qs?.length > 0 && <div className="text-[12px] text-slate-400">{qsText(x.qs)}</div>}
              </div>
            ))}
          </section>
        )}
        {strengths.length > 0 && (
          <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-2">
            <div className="text-[14px] font-bold">살릴 수 있는 강점</div>
            <ul className="flex flex-col gap-1.5 list-disc pl-5">
              {strengths.map((s, i) => <li key={i} className="text-[13.5px] leading-6 text-slate-700">{s}</li>)}
            </ul>
          </section>
        )}
      </div>

      {/* 질문별 한 줄 */}
      {perQ.length > 0 && (
        <section className="rounded-2xl border border-slate-200 bg-white px-5 py-4 flex flex-col gap-2">
          <div className="text-[14px] font-bold">질문별 한 줄</div>
          {perQ.map(p => (
            <div key={p.no} className="flex items-start gap-2.5 py-1.5 border-t border-slate-100 first:border-t-0">
              <span className="text-[12.5px] font-bold text-slate-500 w-8 flex-shrink-0 pt-0.5">Q{p.no}</span>
              <span className={`text-[11.5px] font-bold px-2 py-0.5 rounded-md flex-shrink-0 ${VERDICT[p.verdict] ?? VERDICT['보완']}`}>{p.verdict}</span>
              <span className="text-[13.5px] leading-6 text-slate-700">{p.note}</span>
            </div>
          ))}
        </section>
      )}

      {/* 먼저 고칠 것 */}
      {priorities.length > 0 && (
        <section className="rounded-2xl border border-blue-200 bg-blue-50 px-5 py-4 flex flex-col gap-2">
          <div className="text-[14px] font-bold text-blue-800">다음 면접 전까지 먼저 고칠 것</div>
          <ol className="flex flex-col gap-1.5">
            {priorities.map((p, i) => (
              <li key={i} className="flex gap-2.5 text-[14px] leading-6 text-slate-800">
                <span className="w-6 h-6 rounded-full bg-orange-500 text-white text-[12px] font-extrabold flex items-center justify-center flex-shrink-0">{i + 1}</span>
                <span>{p}</span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}