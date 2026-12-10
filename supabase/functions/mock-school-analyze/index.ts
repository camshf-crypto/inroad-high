// supabase/functions/mock-school-analyze/index.ts
// ===============================================
// 고등 모의면접 — 질문 하나의 답변을 "지원 대학 · 학과 기준"으로 분석
//   past-analyze(기출 분석)와 같은 평가 방식 + 모의면접용 칸 추가
//   화면: src/pages/admin/_pages/mockexam/SchoolAnalysisCard.tsx
//   저장: high_mock_exam_questions.ai_feedback.school (화면 쪽에서 저장)
//
//   입력: university, department, question, answer, questionType, studentId(선택)
//   출력: { success, analysis: SchoolAnalysis }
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

const FIELD_MAP = [
  { col: 'score_personality', label: '인성', code: 'PERSONALITY' },
  { col: 'score_major_fit', label: '전공적합성', code: 'MAJOR_FIT' },
  { col: 'score_academic', label: '학업역량', code: 'ACADEMIC' },
  { col: 'score_communication', label: '의사소통역량', code: 'COMMUNICATION' },
  { col: 'score_community', label: '공동체역량', code: 'COMMUNITY' },
  { col: 'score_career', label: '진로', code: 'CAREER' },
  { col: 'score_self_directed', label: '자기주도', code: 'SELF_DIRECTED' },
  { col: 'score_admission_fit', label: '전형취지적합성', code: 'ADMISSION_FIT' },
  { col: 'score_security', label: '안보관', code: 'SECURITY' },
] as const

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  try {
    const { university = '', department = '', question = '', answer = '', questionType = '', studentId } = await req.json()
    if (!university || !question || !String(answer).trim()) {
      return json({ success: false, error: '대학 · 질문 · 학생 답변이 모두 있어야 해요' }, 400)
    }

    const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    const safe = async (p: PromiseLike<any>) => { try { return (await p)?.data ?? null } catch { return null } }

    // 학교 메타 · 가중치 · 학생 진로 컨셉 · 실제 면접 후기 프로필(있으면)
    const [meta, weights, concept, profsAll] = await Promise.all([
      safe(supabase.from('university_meta').select('*').eq('university_name', university).maybeSingle()),
      safe(supabase.from('university_weights').select('*').eq('university_name', university).maybeSingle()),
      studentId
        ? safe(supabase.from('student_concept').select('type_code, type_name, major, career, keywords, custom_goal')
            .eq('student_id', studentId).eq('status', 'approved').order('created_at', { ascending: false }).limit(1).maybeSingle())
        : Promise.resolve(null),
      safe(supabase.from('interview_school_profile').select('*').range(0, 4999)),
    ])
    const profs = (profsAll ?? []).filter((r: any) => normUniv(r.university) === normUniv(university))
    const prof: any = profs.find((r: any) => department && r.major === department) ?? profs.find((r: any) => !r.major) ?? profs[0] ?? null

    // 가중치 > 0 인 평가 항목만
    let active = weights
      ? FIELD_MAP.map(f => ({ ...f, weight: Number((weights as any)[f.col]) || 0 })).filter(f => f.weight > 0)
      : []
    const hasCriteria = active.length > 0
    if (!hasCriteria) {
      active = [
        { ...FIELD_MAP[0], weight: 33 },
        { ...FIELD_MAP[1], weight: 34 },
        { ...FIELD_MAP[2], weight: 33 },
      ]
    }

    const tailStyle: string | null = meta?.tail_style || meta?.question_style || null

    const metaText = meta ? `
【${university} 면접관 핵심 관점】 ${meta.interviewer_perspective || '(정보 없음)'}
【질문 출제 특징】 ${meta.question_style || '(정보 없음)'}
【고득점 답변 구성】 ${meta.high_score_structure || '(정보 없음)'}
【선호하는 학생 유형】 ${meta.preferred_student_type || '(정보 없음)'}
【평가 톤】 ${meta.evaluation_tone || '(정보 없음)'}` : `(${university} 학교별 평가 기준 데이터 없음 — 일반 기준으로 분석)`

    const kw = concept?.keywords ? (Array.isArray(concept.keywords) ? concept.keywords.join(', ') : String(concept.keywords)) : ''
    const conceptText = concept ? `
【학생 진로 컨셉 (진로계열검사 · 선생님 승인)】
유형 ${concept.type_name || '-'} · 지망 학과 ${concept.major || '-'} · 목표 진로 ${concept.career || '-'}${kw ? ` · 키워드 ${kw}` : ''}${concept.custom_goal ? ` · 세부 목표 ${concept.custom_goal}` : ''}` : ''

    const profText = prof?.flow ? `【이 대학 실제 면접 순서 (면접 후기 기반)】 ${prof.flow}` : ''

    const system = `당신은 ${university} 면접 평가 전문가이자 대입 면접 코치입니다.
학원 현장 모의면접에서 학생이 말한 답변(녹음을 받아 적은 글)을 이 학교 기준으로 분석합니다.
띄어쓰기 · 비슷한 소리 오류 · "음, 어" 같은 군말은 문제 삼지 않습니다.
${metaText}
${conceptText}
${profText}

【평가 항목 — 이 항목만, 한글 라벨 그대로】
${active.map(f => `- ${f.label}: 만점 ${f.weight}점`).join('\n')}

【규칙】
1. 모든 글은 한글. 영어 라벨 금지.
2. score 는 1 이상 만점 이하 정수 (0 금지).
3. 근거는 학생이 실제로 한 말에서만. 답변에 없는 경험 · 사실을 지어내지 않습니다.
4. practiceAnswer(연습 답변)는 학생이 한 말의 내용만 써서, 이 학교가 원하는 구조로 다시 정리한 1인칭 답변 (새 경험 추가 금지, 6~9문장).
5. distribution 은 이 답변이 어떤 평가 항목에 힘이 실렸는지, 위 평가 항목 중에서 골라 합계 100.
6. 선생님이 학생에게 그대로 읽어 줄 수 있게 쉬운 말로.`

    const user = `질문${questionType ? ` [${questionType}]` : ''}: ${question}
지원 학과: ${department || '(미입력)'}

학생 답변:
${answer}

아래 JSON 만 출력:
{
  "evalCriteria": "${university}만의 평가 기준 한 문장",
  "scores": [
${active.map(f => `    { "label": "${f.label}", "score": 1~${f.weight}, "max": ${f.weight}, "desc": "이 항목 평가 한 줄 (답변 근거)" }`).join(',\n')}
  ],
  "summary": "이 학교 면접관 입장의 종합 평가 3~5문장",
  "strengths": ["강점 2~3개"],
  "improvements": ["실행 가능한 개선점 2~4개"],
  "tailSuggestions": ["이 학교 스타일로 이어서 물어볼 꼬리질문 4개"]${concept ? `,
  "conceptCheck": {
    "isAligned": true 또는 false,
    "matchLevel": "높음 | 보통 | 낮음",
    "alignmentReason": "진로 컨셉과 맞는 부분 2~4문장",
    "misalignment": "어긋나거나 부족한 부분 2~4문장",
    "improvement": "진로 컨셉에 맞게 보완하는 방법 2~4문장"
  }` : ''},
  "distribution": [{ "factorCode": "영문 코드(${active.map(f => f.code).join(' | ')})", "factorName": "한글 항목명", "distribution": 0~100, "evidence": "그렇게 본 학생 답변 속 짧은 말" }],
  "structureComment": "지금 답변 구조의 문제와 이 학교가 원하는 구조 2~3문장 (예: 결론 → 경험 → 배운 점 → 학과 연결)",
  "practiceAnswer": "학생이 한 말만으로 다시 정리한 연습 답변"
}`

    const ai = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o', temperature: 0.3, max_tokens: 3000, response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    })
    if (!ai.ok) throw new Error('AI 분석 실패: ' + (await ai.text()).slice(0, 300))
    const out = JSON.parse((await ai.json()).choices?.[0]?.message?.content ?? '{}')

    // 점수 정리 — 활성 항목만, 1~만점
    const byLabel = new Map(active.map(f => [f.label, f]))
    const byCode = new Map(active.map(f => [f.code, f]))
    const scores = (Array.isArray(out.scores) ? out.scores : [])
      .map((s: any) => {
        const f = byLabel.get(String(s.label).trim()) ?? byCode.get(String(s.label).toUpperCase().trim())
        if (!f) return null
        const score = Math.min(f.weight, Math.max(1, Math.round(Number(s.score) || 1)))
        return { label: f.label, score, max: f.weight, desc: String(s.desc ?? '') }
      })
      .filter(Boolean) as { label: string; score: number; max: number; desc: string }[]
    const tScore = scores.reduce((a, s) => a + s.score, 0)
    const tMax = scores.reduce((a, s) => a + s.max, 0)

    // 분포 정리 — 합계 100
    let distribution = (Array.isArray(out.distribution) ? out.distribution : [])
      .map((d: any) => {
        const f = byCode.get(String(d.factorCode ?? '').toUpperCase().trim()) ?? byLabel.get(String(d.factorName ?? '').trim())
        return f ? { factorCode: f.code, factorName: f.label, distribution: Math.max(0, Number(d.distribution) || 0), evidence: String(d.evidence ?? '') } : null
      })
      .filter((d: any) => d && d.distribution > 0) as any[]
    const dSum = distribution.reduce((a, d) => a + d.distribution, 0)
    if (dSum > 0) distribution = distribution.map(d => ({ ...d, distribution: Math.round((d.distribution / dSum) * 100) }))

    const analysis = {
      evalCriteria: String(out.evalCriteria ?? ''),
      scores,
      total: { score: tScore, max: tMax, percent: tMax ? Math.round((tScore / tMax) * 100) : 0 },
      summary: String(out.summary ?? ''),
      strengths: (out.strengths ?? []).map(String).slice(0, 3),
      improvements: (out.improvements ?? []).map(String).slice(0, 4),
      tailSuggestions: (out.tailSuggestions ?? []).map(String).slice(0, 4),
      ...(concept && out.conceptCheck ? {
        conceptCheck: {
          isAligned: !!out.conceptCheck.isAligned,
          matchLevel: ['높음', '보통', '낮음'].includes(out.conceptCheck.matchLevel) ? out.conceptCheck.matchLevel : '보통',
          alignmentReason: String(out.conceptCheck.alignmentReason ?? ''),
          misalignment: String(out.conceptCheck.misalignment ?? ''),
          improvement: String(out.conceptCheck.improvement ?? ''),
        },
      } : {}),
      distribution,
      structureComment: String(out.structureComment ?? ''),
      practiceAnswer: String(out.practiceAnswer ?? ''),
      school: {
        university, department, tailStyle,
        hasMeta: !!meta, hasCriteria, criteriaCount: hasCriteria ? active.length : 0,
        profile: prof ? {
          major: prof.major ?? undefined,
          reviews: Array.isArray(prof.reviews) ? prof.reviews.length : (Number(prof.reviews) || undefined),
          flow: prof.flow ?? undefined,
          firstQ: prof.first_q ?? prof.firstQ ?? undefined,
          reliability: prof.reliability ?? undefined,
        } : null,
      },
    }

    return json({ success: true, analysis })
  } catch (e) {
    return json({ success: false, error: String((e as Error)?.message ?? e) }, 500)
  }
})