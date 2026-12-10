// supabase/functions/mock-overall-analyze/index.ts  (비커스 고등용)
// ===============================================
// 현장 모의면접 — 학생 한 명의 "전체 진단" (bkurs-voice 01 대입 모의면접과 같은 방식)
//   비커스 DB에 맞춘 점: student_concept 는 학년별 여러 줄이라 승인된 줄 → 최신 학년 순으로 고름
//                        interview_school_profile 이 없으면 그냥 건너뜀
//   질문 하나하나 보기 전에, 면접 전체를 한 번에 보고 무엇이 문제인지 먼저 말해 준다.
//   예) 콘텐츠 기획자가 되고 싶다고 했는데 답변 대부분이 마케팅 이야기 → 진로와 답변이 어긋남
//
//   입력 (JSON)
//     university, department, studentId(선택)
//     items: [{ no, type, question, answer, tails: [{ question, answer }] }]
//
//   돌려주는 것
//     headline     핵심 진단 한 문장 (제목)
//     review       총평 문단 — 무엇이 문제인지 · 면접관에게 어떻게 보이는지 · 무엇부터 바꿀지
//     statedGoal   학생이 답변에서 밝힌 진로 · 목표 (없으면 '')
//     fit          { level: 맞음|부분|어긋남, summary }  — 진로 · 지원 학과와 답변 내용이 맞는지
//     themes       [{ label, share, qs }]  — 답변들이 실제로 무슨 이야기를 했는지 (합 100)
//     issues       [{ title, detail, qs }] — 여러 답변에 걸쳐 반복되는 문제
//     strengths    [string]
//     perQuestion  [{ no, verdict: 좋음|보완|어긋남, note }]
//     priorities   [string] — 다음 면접 전까지 먼저 고칠 것 순서대로
// ===============================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const OPENAI_API_KEY = Deno.env.get('OPENAI_API_KEY')!
const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })
const normUniv = (x: string) => (x ?? '').replace(/\s|\(.*?\)/g, '').replace(/학교$/, '').replace(/대학$/, '대')

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const { university = '', department = '', studentId, items = [] } = await req.json()
    const list = (items as any[]).filter(x => String(x.answer ?? '').trim()).slice(0, 30)
    if (!list.length) return json({ success: false, error: '받아 적은 학생 답변이 없어요' }, 400)

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    const [metaRes, conceptRes, profRes] = await Promise.all([
      university ? supabase.from('university_meta').select('*').eq('university_name', university).maybeSingle() : Promise.resolve({ data: null }),
      studentId
        ? supabase.from('student_concept').select('grade, status, type_name, major, career, custom_goal').eq('student_id', studentId)
        : Promise.resolve({ data: [] }),
      supabase.from('interview_school_profile').select('university, major, flow, reviews').range(0, 4999),
    ])
    const meta: any = metaRes.data
    // 학년별 여러 줄 중: 승인된 줄 우선 → 높은 학년 우선
    const gradeRank = (g: string) => ({ '고3': 3, '고2': 2, '고1': 1 } as Record<string, number>)[g] ?? 0
    const conceptRows: any[] = ((conceptRes as any).data ?? []).filter((r: any) => r.major || r.career || r.custom_goal)
    conceptRows.sort((a, b) => (Number(b.status === 'approved') - Number(a.status === 'approved')) || (gradeRank(b.grade) - gradeRank(a.grade)))
    const concept: any = conceptRows[0] ?? null
    const profs = ((profRes as any).data ?? []).filter((r: any) => normUniv(r.university) === normUniv(university))
    const prof = profs.find((r: any) => department && r.major === department) ?? profs.find((r: any) => !r.major) ?? null

    const qa = list.map(x => {
      const tails = (x.tails ?? []).filter((t: any) => String(t.answer ?? '').trim())
        .map((t: any, k: number) => `   └ 꼬리 ${k + 1}: ${t.question}\n     답: ${t.answer}`).join('\n')
      return `Q${x.no} [${x.type || '-'}] ${x.question}\n   답: ${x.answer}${tails ? '\n' + tails : ''}`
    }).join('\n\n')

    const context = [
      `지원 대학 · 학과: ${university || '(미입력)'} ${department || ''}`.trim(),
      concept ? `학생 진로 컨셉${concept.status === 'approved' ? ' (선생님이 승인)' : ''}: 희망 학과 ${concept.major || '-'} · 희망 진로 ${concept.career || '-'}${concept.custom_goal ? ` · 목표 ${concept.custom_goal}` : ''}` : '',
      meta?.interviewer_perspective ? `이 대학 면접관 관점: ${meta.interviewer_perspective}` : '',
      meta?.preferred_student_type ? `이 대학이 선호하는 학생: ${meta.preferred_student_type}` : '',
      prof?.flow ? `이 대학 실제 면접 순서: ${prof.flow}` : '',
    ].filter(Boolean).join('\n')

    const system = `당신은 대입 면접 15년 경력의 입학사정관 출신 면접 코치입니다.
학원에서 진행한 현장 모의면접 한 회차 전체를 보고, 질문 하나하나를 고치기 전에 "이 학생 면접 전체에서 무엇이 문제인지"를 먼저 진단합니다.
답변은 녹음을 받아 적은 글이라 띄어쓰기 · 비슷한 소리 오류와 "음, 어" 군말은 문제 삼지 않습니다.

가장 먼저 볼 것: 일관성
- 학생이 답변에서 밝힌 진로 · 목표(예: "콘텐츠 기획자가 되고 싶다")와, 실제 답변들의 경험 · 관심사(예: 대부분 마케팅 이야기)가 맞는가
- 그 진로 · 목표가 지원 학과와 맞는가
- 답변끼리 서로 다른 사람처럼 말하거나, 앞뒤가 다른 곳이 있는가
그다음: 여러 답변에 걸쳐 반복되는 습관 (예: 모든 답이 결론 없이 끝남, 경험만 나열하고 배운 점 없음, 학과와 연결이 없음, 너무 짧음)

원칙
- 근거는 반드시 학생의 실제 답변 (질문 번호로 가리킴). 답변에 없는 경험 · 사실을 지어내지 않습니다.
- 진로 · 목표를 학생이 말하지 않았다면 statedGoal 은 '' 로 두고, 지원 학과 기준으로만 판단합니다.
- 답변이 1~2개뿐이면 그만큼만 판단하고, 판단하기 어려운 건 어렵다고 씁니다.
- 선생님이 학생에게 그대로 읽어 줄 수 있게, 쉬운 말로. review 만큼은 충분히 길고 구체적으로.

JSON 만 출력:
{
 "headline": "이 면접 전체의 핵심 문제를 한 문장으로 (제목처럼)",
 "review": "총평 5~7문장. ① 학생이 말한 진로·목표와 지원 학과 ② 답변들이 실제로 어떤 이야기로 흘렀는지 (질문 번호 근거) ③ 그래서 면접관에게 이 학생이 어떤 사람으로 보일지 ④ 이 대학 · 학과 평가 기준에서 그게 왜 손해인지 ⑤ 살릴 수 있는 강점 ⑥ 다음 면접까지 답변 방향을 어떻게 바꿀지. 선생님이 학생에게 그대로 읽어 줄 수 있는 말투로, 한 문단",
 "statedGoal": "학생이 답변에서 직접 밝힌 진로 · 목표 (없으면 빈 문자열)",
 "fit": { "level": "맞음 | 부분 | 어긋남", "summary": "진로 · 지원 학과와 답변 내용이 얼마나 맞는지, 왜 그런지 2~3문장 (질문 번호 근거)" },
 "themes": [{ "label": "답변들이 실제로 한 이야기 주제 (예: 마케팅, 간호 봉사, 생명과학 실험)", "share": 0~100, "qs": [질문 번호] }],
 "issues": [{ "title": "반복되는 문제 (짧게)", "detail": "무엇이 어떻게 문제인지 1~2문장", "qs": [질문 번호] }],
 "strengths": ["면접 전체에서 잘한 점"],
 "perQuestion": [{ "no": 질문 번호, "verdict": "좋음 | 보완 | 어긋남", "note": "한 줄" }],
 "priorities": ["다음 면접 전까지 먼저 고칠 것 (가장 중요한 것부터)"]
}
themes 는 2~5개 · share 합 100. issues 는 1~4개. strengths 0~3개. priorities 2~3개. perQuestion 은 모든 질문.`

    const ai = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o', temperature: 0.3, max_tokens: 3500, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: `${context}\n\n【면접 기록】\n${qa}` }],
      }),
    })
    if (!ai.ok) throw new Error('AI 분석 실패: ' + (await ai.text()).slice(0, 300))
    const out = JSON.parse((await ai.json()).choices?.[0]?.message?.content ?? '{}')

    const nos = new Set(list.map(x => Number(x.no)))
    const qs = (a: any) => (Array.isArray(a) ? a.map(Number).filter((n: number) => nos.has(n)) : [])
    const level = ['맞음', '부분', '어긋남'].includes(out.fit?.level) ? out.fit.level : '부분'
    let themes = (out.themes ?? []).slice(0, 5).map((t: any) => ({ label: String(t.label ?? ''), share: Math.max(0, Number(t.share) || 0), qs: qs(t.qs) })).filter((t: any) => t.label)
    const sum = themes.reduce((a: number, t: any) => a + t.share, 0)
    if (sum > 0) themes = themes.map((t: any) => ({ ...t, share: Math.round((t.share / sum) * 100) }))

    return json({
      success: true,
      overall: {
        headline: String(out.headline ?? ''),
        review: String(out.review ?? ''),
        statedGoal: String(out.statedGoal ?? ''),
        fit: { level, summary: String(out.fit?.summary ?? '') },
        themes,
        issues: (out.issues ?? []).slice(0, 4).map((x: any) => ({ title: String(x.title ?? ''), detail: String(x.detail ?? ''), qs: qs(x.qs) })).filter((x: any) => x.title),
        strengths: (out.strengths ?? []).map(String).slice(0, 3),
        perQuestion: (out.perQuestion ?? []).filter((p: any) => nos.has(Number(p.no)))
          .map((p: any) => ({ no: Number(p.no), verdict: ['좋음', '보완', '어긋남'].includes(p.verdict) ? p.verdict : '보완', note: String(p.note ?? '') })),
        priorities: (out.priorities ?? []).map(String).slice(0, 3),
        basis: { university, department, concept: !!concept },
      },
    })
  } catch (e) {
    return json({ success: false, error: String((e as Error)?.message ?? e) }, 500)
  }
})