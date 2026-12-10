import { useState, useEffect, useMemo, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import {
  RadarChart, PolarGrid, PolarAngleAxis, PolarRadiusAxis, Radar,
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts'
import {
  useMyMockExams,
  useMyMockExamQuestions,
  useMyMockExamMajor,
  useStartMockExam,
  useSubmitQuestionAnswer,
  useSubmitMajorAnswer,
  useSubmitMockExam,
  useMyMockExamReport,
  useGenerateMockTail,
  getStatusLabel,
  getTypeColor,
  type MockExamQuestion,
} from '../../_hooks/useMyHighMockExam'
import { useAtomValue } from 'jotai'
import { academyState } from '@/lib/auth/atoms'

// 내 프로필 조회 (이름, 학년 등)
function useMyProfile() {
  return useQuery({
    queryKey: ['my-profile-for-mockexam'],
    queryFn: async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return null
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id)
        .single()
      return data
    },
    refetchInterval: 2000,
  })
}

// 🆕 활성화된 학과 목록 조회 (high_major_seed)
function useActiveMajors() {
  return useQuery({
    queryKey: ['active-majors-for-mockexam'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('high_major_seed')
        .select('id, name')
        .eq('is_active', true)
        .order('name', { ascending: true })
      if (error) throw error
      return data || []
    },
    staleTime: 5 * 60 * 1000, // 5분 캐시
  })
}

const THEME = {
  accent: '#2563EB',
  accentDark: '#1E3A8A',
  accentBg: '#EFF6FF',
  accentBorder: '#93C5FD',
  accentShadow: 'rgba(37, 99, 235, 0.15)',
}


// 기본 시간 (초)
const DEFAULT_MAIN_TIME = 120     // 본 질문 2분
const DEFAULT_TAIL_TIME = 90      // 꼬리질문 1분 30초
const DEFAULT_MAJOR_SUB_TIME = 120
const DEFAULT_MAJOR_OBJ_TIME = 30

// 카운트다운 (꼬리질문 등장 후 답변 시작까지 대기)
const TAIL_COUNTDOWN_SEC = 3

// ═══════════════════════════════════════════════════════════
// Phase
// ═══════════════════════════════════════════════════════════
type Phase =
  | 'before'
  | 'interview'
  | 'tail-loading'
  | 'tail-countdown'
  | 'tail-answer'
  | 'interlude'
  | 'major'
  | 'done'

// ═══════════════════════════════════════════════════════════
// 현장 모의면접 결과 (원장님이 학원에서 녹음으로 진행한 회차)
//   선생님이 "보내기" 한 질문만 보여줌: 질문 · 내 답변 · 꼬리질문 · 선생님 피드백 · AI 5항목
// ═══════════════════════════════════════════════════════════
const LIVE_LEVEL: Record<string, { bg: string; color: string; bar: string; width: string }> = {
  '상': { bg: '#DBEAFE', color: '#1D4ED8', bar: '#2563EB', width: '100%' },
  '중': { bg: '#F1F5F9', color: '#334155', bar: '#2563EB', width: '62%' },
  '하': { bg: '#FFEDD5', color: '#C2410C', bar: '#F97316', width: '28%' },
}

// 컨셉 맞춤 + 말버릇 (군말 횟수 · 반복 습관)
function ConceptHabits({ fb }: { fb: any }) {
  const fillers = Object.entries((fb?.fillers ?? {}) as Record<string, number>).sort((a, b) => b[1] - a[1])
  const habits: string[] = fb?.habits ?? []
  const c = fb?.concept as { level: string; comment: string } | null | undefined
  if (!c && !fillers.length && !habits.length) return null
  const lv: Record<string, [string, string]> = { '상': ['#DBEAFE', '#1D4ED8'], '중': ['#F1F5F9', '#334155'], '하': ['#FFEDD5', '#C2410C'] }
  const [cbg, cfg] = c ? (lv[c.level] ?? lv['중']) : lv['중']
  return (
    <div className="flex flex-col gap-2 rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-3">
      {c && (
        <div className="flex items-start gap-2">
          <span className="text-[11.5px] font-extrabold px-2 py-0.5 rounded-md flex-shrink-0" style={{ background: cbg, color: cfg }}>컨셉 {c.level}</span>
          <span className="text-[13px] leading-[1.6] text-slate-700">
            {c.comment}{fb?.conceptText ? <span className="text-slate-400"> · {fb.conceptText}</span> : null}
          </span>
        </div>
      )}
      {(fillers.length > 0 || habits.length > 0) && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[12px] font-bold text-slate-600">말버릇</div>
          {fillers.length > 0 && (
            <div className="flex gap-1.5 flex-wrap">
              {fillers.map(([w, n]) => (
                <span key={w} className="text-[12px] font-bold px-2 py-0.5 rounded-full bg-white border border-slate-300 text-slate-700">“{w}” {n}번</span>
              ))}
            </div>
          )}
          {habits.map(h => <div key={h} className="text-[12.5px] text-slate-600 leading-[1.5]">· {h}</div>)}
        </div>
      )}
    </div>
  )
}

function LiveResultView({ mains, questions }: { mains: any[]; questions: any[] }) {
  const liveMains = mains.filter(m => m.answer_source === 'live' && m.student_answer)
  const sent = liveMains.filter(m => m.feedback_sent_at)
  const waiting = liveMains.length - sent.length

  // 보낸 질문들의 AI 평가를 항목별 평균으로 (한눈에 보기)
  const avg = (() => {
    const score: Record<string, number> = { '상': 3, '중': 2, '하': 1 }
    const sum: Record<string, { s: number; n: number }> = {}
    for (const m of sent) {
      for (const t of (m.ai_feedback?.tags ?? []) as { label: string; level: string }[]) {
        sum[t.label] ??= { s: 0, n: 0 }
        sum[t.label].s += score[t.level] ?? 2
        sum[t.label].n += 1
      }
    }
    return Object.entries(sum).map(([label, v]) => {
      const a = v.s / v.n
      return { label, level: a >= 2.5 ? '상' : a >= 1.6 ? '중' : '하' }
    })
  })()

  if (liveMains.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center gap-2">
        <div className="text-5xl">🎤</div>
        <div className="text-[15px] font-bold text-ink">학원에서 보는 현장 모의면접이에요</div>
        <div className="text-[12px] text-ink-secondary">면접이 끝나고 선생님이 피드백을 보내면 여기에 나와요.</div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {sent.length > 0 && avg.length > 0 && (
        <div className="bg-white border border-line rounded-2xl p-4 flex flex-col gap-2.5">
          <div className="text-[14px] font-bold text-ink">이번 면접 한눈에</div>
          {avg.map(t => {
            const ls = LIVE_LEVEL[t.level]
            return (
              <div key={t.label} className="flex items-center gap-2.5">
                <div className="w-[78px] flex-shrink-0 text-[12.5px] text-ink-secondary">{t.label}</div>
                <div className="flex-1 h-2 rounded bg-gray-100 overflow-hidden">
                  <div className="h-full rounded" style={{ width: ls.width, background: ls.bar }} />
                </div>
                <div className="w-7 text-center text-[12px] font-extrabold" style={{ color: ls.color }}>{t.level}</div>
              </div>
            )
          })}
        </div>
      )}

      {waiting > 0 && (
        <div className="text-[12.5px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
          선생님이 {waiting}개 질문의 피드백을 확인하고 있어요. 곧 와요.
        </div>
      )}

      {liveMains.map((m, i) => {
        const tails = questions
          .filter(q => q.parent_id === m.id && q.student_answer)
          .sort((a, b) => (a.tail_index || 0) - (b.tail_index || 0))
        if (!m.feedback_sent_at) {
          return (
            <div key={m.id} className="bg-white border border-line rounded-2xl p-4 flex flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full" style={{ color: THEME.accentDark, background: THEME.accentBg }}>Q{i + 1}</span>
                {m.type && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: getTypeColor(m.type).bg, color: getTypeColor(m.type).color }}>{m.type}</span>}
              </div>
              <div className="text-[14px] font-bold text-ink leading-[1.6]">{m.question_text}</div>
              <div className="text-[12px] text-ink-muted">선생님이 확인하고 있어요. 곧 피드백이 와요.</div>
            </div>
          )
        }
        const fb = m.ai_feedback ?? {}
        return (
          <div key={m.id} className="bg-white border border-line rounded-2xl p-4 flex flex-col gap-3">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full" style={{ color: THEME.accentDark, background: THEME.accentBg }}>Q{i + 1}</span>
              {m.type && <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: getTypeColor(m.type).bg, color: getTypeColor(m.type).color }}>{m.type}</span>}
              {m.answer_duration_sec ? <span className="text-[10px] text-ink-muted ml-auto">답변 {Math.floor(m.answer_duration_sec / 60)}분 {m.answer_duration_sec % 60}초</span> : null}
            </div>
            <div className="text-[15px] font-bold text-ink leading-[1.6]">{m.question_text}</div>

            <div className="bg-gray-50 border border-line rounded-xl px-3.5 py-3 flex flex-col gap-1">
              <div className="text-[11px] font-bold text-ink-muted">내 답변 (받아 적은 글)</div>
              <div className="text-[13px] leading-[1.8] text-ink whitespace-pre-wrap">{m.student_answer}</div>
            </div>

            {tails.length > 0 && (
              <div className="flex flex-col gap-2.5">
                {tails.map((t, k) => (
                  <div key={t.id} className="pl-3 flex flex-col gap-1" style={{ borderLeft: '3px solid #FDE68A' }}>
                    <div className="text-[12.5px] font-bold text-ink">꼬리 {k + 1} · {t.question_text}</div>
                    <div className="text-[12.5px] leading-[1.7] text-ink-secondary whitespace-pre-wrap">{t.student_answer}</div>
                    {t.ai_feedback?.improve && <div className="text-[12px] text-orange-700 leading-[1.6]">다음엔: {t.ai_feedback.improve}</div>}
                  </div>
                ))}
              </div>
            )}

            {m.teacher_feedback && (
              <div className="rounded-xl px-3.5 py-3 flex flex-col gap-1" style={{ background: THEME.accentBg, border: `1px solid ${THEME.accentBorder}` }}>
                <div className="text-[11px] font-extrabold" style={{ color: THEME.accentDark }}>선생님 피드백</div>
                <div className="text-[13.5px] leading-[1.75] text-ink whitespace-pre-wrap">{m.teacher_feedback}</div>
              </div>
            )}

            {(fb.tags ?? []).length > 0 && (
              <div className="flex flex-col gap-1.5">
                {(fb.tags as { label: string; level: string }[]).map(t => {
                  const ls = LIVE_LEVEL[t.level] ?? LIVE_LEVEL['중']
                  return (
                    <div key={t.label} className="flex items-center gap-2.5">
                      <div className="w-[78px] flex-shrink-0 text-[12px] text-ink-secondary">{t.label}</div>
                      <div className="flex-1 h-1.5 rounded bg-gray-100 overflow-hidden">
                        <div className="h-full rounded" style={{ width: ls.width, background: ls.bar }} />
                      </div>
                      <div className="w-7 text-center text-[11px] font-extrabold rounded py-0.5" style={{ background: ls.bg, color: ls.color }}>{t.level}</div>
                    </div>
                  )
                })}
                <div className="text-[11px] text-ink-muted">
                  {fb.charsPerMin ? `말 속도 1분 ${fb.charsPerMin}자 (보통 250~350)` : ''}
                </div>
                <ConceptHabits fb={fb} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════
// 현장 면접 대기 (학생 핸드폰 · 태블릿 · 노트북)
//   원장이 녹음 시작을 누르면 이 화면에서 얼굴 분석(+필요하면 녹음)이 켜지고, 끝을 누르면 결과를 보냄
//   - 얼굴: 카메라로 얼굴에 초록 윤곽선을 그리고 시선·표정·고개 움직임을 숫자로만 셈 (영상은 저장 안 함)
//   - 소리: 원장이 무선 마이크를 안 쓰는 학생이면 이 기기로 대답을 녹음해서 올림
//   채널: live-mock-{내 id} (원장 진행 화면과 같은 이름)
// ═══════════════════════════════════════════════════════════
function pickAudioType() {
  if (typeof MediaRecorder === 'undefined') return { mime: '', ext: 'webm' }
  if (MediaRecorder.isTypeSupported('audio/webm')) return { mime: 'audio/webm', ext: 'webm' }
  if (MediaRecorder.isTypeSupported('audio/mp4')) return { mime: 'audio/mp4', ext: 'mp4' }   // 아이폰 사파리
  return { mime: '', ext: 'webm' }
}

// ───────── 얼굴 분석 (MediaPipe · 기기 안에서만 계산) ─────────
const MP_VER = '0.10.14'
// 아이폰·아이패드는 GPU 방식이 조용히 실패하는 경우가 많아서 처음부터 CPU 방식
const IS_IOS = typeof navigator !== 'undefined' &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && (navigator as any).maxTouchPoints > 1))
const landmarkerPromises: Record<string, Promise<any> | undefined> = {}
function loadLandmarker(delegate: 'GPU' | 'CPU' = IS_IOS ? 'CPU' : 'GPU') {
  if (!landmarkerPromises[delegate]) {
    const p = (async () => {
      const vision: any = await import('@mediapipe/tasks-vision')
      const files = await vision.FilesetResolver.forVisionTasks(`https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VER}/wasm`)
      const make = (d: 'GPU' | 'CPU') => vision.FaceLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
          delegate: d,
        },
        runningMode: 'VIDEO', numFaces: 1,
        outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
      })
      let lm: any, used: 'GPU' | 'CPU' = delegate
      try { lm = await make(delegate) } catch { lm = await make('CPU'); used = 'CPU' }
      return { lm, vision, used }
    })()
    landmarkerPromises[delegate] = p
    p.catch(() => { delete landmarkerPromises[delegate] })
  }
  return landmarkerPromises[delegate]!
}

interface FaceAcc {
  startT: number; frames: number; face: number; gaze: number; down: number; away: number
  smile: number; brow: number; press: number; blinks: number; closed: boolean; moves: number
  refYaw: number | null; refPitch: number | null; earlyFace: number; earlyTense: number; calibrated: boolean
}
const newAcc = (calibrated: boolean): FaceAcc => ({
  startT: performance.now(), frames: 0, face: 0, gaze: 0, down: 0, away: 0, smile: 0, brow: 0, press: 0,
  blinks: 0, closed: false, moves: 0, refYaw: null, refPitch: null, earlyFace: 0, earlyTense: 0, calibrated,
})
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0 }

// 얼굴 각도 (도) — 4x4 변환행렬(열 우선)에서 좌우(yaw)·위아래(pitch)
function headPose(m: number[] | Float32Array) {
  const yaw = Math.atan2(m[8], m[10]) * 180 / Math.PI
  const pitch = Math.atan2(-m[9], Math.hypot(m[8], m[10])) * 180 / Math.PI
  return { yaw, pitch }
}

function faceResult(acc: FaceAcc) {
  const sec = Math.max(1, (performance.now() - acc.startT) / 1000)
  const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0)
  return {
    v: 1,
    sec: Math.round(sec),
    facePct: pct(acc.face, acc.frames),          // 얼굴이 화면에 잡힌 비율
    gazePct: pct(acc.gaze, acc.face),            // 면접관 쪽을 본 비율
    downPct: pct(acc.down, acc.face),            // 아래를 본 비율
    awayPct: pct(acc.away, acc.face),            // 옆·위 등 다른 곳을 본 비율
    smilePct: pct(acc.smile, acc.face),          // 미소
    browPct: pct(acc.brow, acc.face),            // 눈썹 찌푸림
    pressPct: pct(acc.press, acc.face),          // 입술 다물기·깨물기
    blinkPerMin: Math.round((acc.blinks / sec) * 60),
    moves: acc.moves,                            // 고개를 크게 움직인 횟수
    movesPerMin: Math.round((acc.moves / sec) * 60),
    earlyTensePct: pct(acc.earlyTense, acc.earlyFace), // 처음 10초 굳은 표정 비율
    calibrated: acc.calibrated,                  // 대기 중에 선생님 쪽 기준을 잡았나
  }
}

function LiveStudentRoom({ onClose }: { onClose: () => void }) {
  const [uid, setUid] = useState<string | null>(null)
  const [stage, setStage] = useState<'ask' | 'ready' | 'rec' | 'upload' | 'err'>('ask')
  const [teacher, setTeacher] = useState(false)
  const [question, setQuestion] = useState('')
  const [msg, setMsg] = useState('')
  const [sec, setSec] = useState(0)
  const [lastSent, setLastSent] = useState(0)
  const [cam, setCam] = useState<'off' | 'loading' | 'on' | 'fail'>('off')
  const [faceSeen, setFaceSeen] = useState(false)
  const [camErr, setCamErr] = useState('')        // 얼굴 인식이 안 될 때 이유 (화면에 보여 줌)
  const [needTap, setNeedTap] = useState(false)   // 자동재생이 막혀서 한 번 눌러야 할 때

  const streamRef = useRef<MediaStream | null>(null)
  const recRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const chRef = useRef<any>(null)
  const recIdRef = useRef<string | null>(null)
  const startedAtRef = useRef(0)
  const wakeRef = useRef<any>(null)
  const timerRef = useRef<number | null>(null)
  const uidRef = useRef<string | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const lmRef = useRef<any>(null)
  const accRef = useRef<FaceAcc | null>(null)        // 녹음 중일 때만 쌓음
  const baseRef = useRef<{ yaw: number[]; pitch: number[] }>({ yaw: [], pitch: [] })  // 대기 중 = 선생님 보는 자세
  const stageRef = useRef(stage)
  stageRef.current = stage

  useEffect(() => {
    void supabase.auth.getUser().then(({ data }) => { setUid(data.user?.id ?? null); uidRef.current = data.user?.id ?? null })
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current)
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      if (recRef.current?.state === 'recording') recRef.current.stop()
      streamRef.current?.getTracks().forEach(t => t.stop())
      try { wakeRef.current?.release?.() } catch { /* 무시 */ }
      if (chRef.current) { void chRef.current.untrack?.(); void supabase.removeChannel(chRef.current) }
    }
  }, [])

  // 화면 꺼짐 방지 — 다른 앱 갔다 오면 다시 요청
  const keepAwake = async () => {
    try { wakeRef.current = await (navigator as any).wakeLock?.request('screen') } catch { /* 지원 안 하는 기기 */ }
  }
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible' && stage !== 'ask') void keepAwake() }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [stage])

  // ── 얼굴 분석 반복 (1초에 15번쯤) ──
  const startFaceLoop = async () => {
    const video = videoRef.current
    if (!video || !streamRef.current?.getVideoTracks().length) { setCamErr('카메라가 꺼져 있어요 (카메라 허용 안 됨)'); setCam('fail'); return }
    setCam('loading')
    try {
      video.srcObject = streamRef.current
      await video.play().catch(() => setNeedTap(true))   // 자동재생 막힘 → 화면 한 번 누르기
      let { lm, vision, used } = await loadLandmarker()
      lmRef.current = lm
      setCam('on')
      let lastT = 0
      let errs = 0
      let switching = false
      const C = vision.FaceLandmarker
      const loop = () => {
        rafRef.current = requestAnimationFrame(loop)
        const now = performance.now()
        // 내 차례(녹음 중)일 때만 1초에 15번, 기다릴 때는 1초에 4번 → 1시간 켜 둬도 덜 뜨겁고 배터리 덜 씀
        const gap = stageRef.current === 'rec' ? 66 : 250
        if (switching || now - lastT < gap || video.readyState < 2 || document.hidden) return
        lastT = now
        let res: any
        try { res = lm.detectForVideo(video, now); errs = 0 } catch (e) {
          // GPU 방식이 기기에서 안 되면 CPU 방식으로 한 번 바꿈
          if (++errs >= 5 && used === 'GPU') {
            switching = true
            void loadLandmarker('CPU').then(r => { lm = r.lm; used = 'CPU'; lmRef.current = r.lm; errs = 0 })
              .catch(err => { console.error('[현장 면접] CPU 전환 실패', err); setCamErr('이 기기에서는 얼굴 인식이 안 돼요'); setCam('fail') })
              .finally(() => { switching = false })
          } else if (errs >= 30) {
            console.error('[현장 면접] 얼굴 인식 오류', e)
            setCamErr('이 기기에서는 얼굴 인식이 안 돼요'); setCam('fail')
            if (rafRef.current) cancelAnimationFrame(rafRef.current)
          }
          return
        }
        const canvas = canvasRef.current
        const ctx = canvas?.getContext('2d')
        if (canvas && ctx) {
          if (canvas.width !== video.videoWidth) { canvas.width = video.videoWidth; canvas.height = video.videoHeight }
          ctx.clearRect(0, 0, canvas.width, canvas.height)
        }
        const pts = res?.faceLandmarks?.[0]
        setFaceSeen(!!pts)
        const acc = accRef.current
        if (acc) acc.frames++
        if (!pts) return

        // 초록 윤곽선
        if (ctx) {
          const du = new vision.DrawingUtils(ctx)
          du.drawConnectors(pts, C.FACE_LANDMARKS_TESSELATION, { color: 'rgba(34,197,94,0.35)', lineWidth: 0.6 })
          for (const k of ['FACE_LANDMARKS_FACE_OVAL', 'FACE_LANDMARKS_LEFT_EYE', 'FACE_LANDMARKS_RIGHT_EYE', 'FACE_LANDMARKS_LEFT_EYEBROW', 'FACE_LANDMARKS_RIGHT_EYEBROW', 'FACE_LANDMARKS_LIPS', 'FACE_LANDMARKS_LEFT_IRIS', 'FACE_LANDMARKS_RIGHT_IRIS']) {
            if (C[k]) du.drawConnectors(pts, C[k], { color: '#22C55E', lineWidth: 1.6 })
          }
        }

        const bs: Record<string, number> = {}
        for (const c of res.faceBlendshapes?.[0]?.categories ?? []) bs[c.categoryName] = c.score
        const mat = res.facialTransformationMatrixes?.[0]?.data
        const pose = mat ? headPose(mat) : { yaw: 0, pitch: 0 }

        // 대기 중: 선생님을 보고 있는 자세를 기준으로 기억 (최근 3초)
        if (!acc) {
          if (stageRef.current === 'ready') {
            const b = baseRef.current
            b.yaw.push(pose.yaw); b.pitch.push(pose.pitch)
            if (b.yaw.length > 45) { b.yaw.shift(); b.pitch.shift() }
          }
          return
        }

        // 녹음 중: 숫자 쌓기
        acc.face++
        const b = baseRef.current
        if (!acc.calibrated && b.yaw.length < 15) { b.yaw.push(pose.yaw); b.pitch.push(pose.pitch) }  // 기준 없으면 처음 1초로
        const by = median(b.yaw), bp = median(b.pitch)
        const dy = Math.abs(pose.yaw - by), dp = Math.abs(pose.pitch - bp)
        const eyeDown = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) / 2
        const eyeSide = Math.max(bs.eyeLookOutLeft ?? 0, bs.eyeLookOutRight ?? 0, bs.eyeLookInLeft ?? 0, bs.eyeLookInRight ?? 0)
        if (eyeDown >= 0.5) acc.down++
        else if (dy < 18 && dp < 14 && eyeSide < 0.6) acc.gaze++
        else acc.away++
        const smile = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) / 2 > 0.35
        const brow = ((bs.browDownLeft ?? 0) + (bs.browDownRight ?? 0)) / 2 > 0.45
        const press = Math.max(bs.mouthPressLeft ?? 0, bs.mouthPressRight ?? 0, bs.mouthRollLower ?? 0) > 0.5
        if (smile) acc.smile++
        if (brow) acc.brow++
        if (press) acc.press++
        const blink = ((bs.eyeBlinkLeft ?? 0) + (bs.eyeBlinkRight ?? 0)) / 2
        if (blink > 0.55 && !acc.closed) { acc.blinks++; acc.closed = true }
        else if (blink < 0.3) acc.closed = false
        if (acc.refYaw === null || acc.refPitch === null) { acc.refYaw = pose.yaw; acc.refPitch = pose.pitch }
        else if (Math.hypot(pose.yaw - acc.refYaw, pose.pitch - acc.refPitch) > 10) { acc.moves++; acc.refYaw = pose.yaw; acc.refPitch = pose.pitch }
        if (now - acc.startT < 10000) { acc.earlyFace++; if (!smile && (brow || press)) acc.earlyTense++ }
      }
      loop()
    } catch (e) {
      console.error('[현장 면접] 얼굴 분석 시작 실패', e)
      setCamErr(navigator.onLine === false ? '인터넷이 끊겨서 얼굴 인식을 불러오지 못했어요' : `얼굴 인식을 불러오지 못했어요 (${String((e as any)?.message ?? e).slice(0, 60)})`)
      setCam('fail')
    }
  }

  // 선생님이 녹음 시작
  const begin = (payload: any) => {
    if (recIdRef.current) return
    recIdRef.current = String(payload?.recId ?? '')
    setQuestion(String(payload?.question ?? ''))
    accRef.current = lmRef.current ? newAcc(baseRef.current.yaw.length >= 15) : null
    const wantAudio = payload?.audio !== false   // 무선 마이크 쓰는 학생이면 false
    if (wantAudio && streamRef.current?.getAudioTracks().length) {
      chunksRef.current = []
      const { mime } = pickAudioType()
      const audioOnly = new MediaStream(streamRef.current.getAudioTracks())
      const rec = new MediaRecorder(audioOnly, mime ? { mimeType: mime } : undefined)
      rec.ondataavailable = e => { if (e.data.size) chunksRef.current.push(e.data) }
      rec.onstop = () => { void upload(rec.mimeType || mime) }
      rec.start()
      recRef.current = rec
    } else {
      recRef.current = null
    }
    startedAtRef.current = Date.now()
    setSec(0)
    if (timerRef.current) window.clearInterval(timerRef.current)
    timerRef.current = window.setInterval(() => setSec(s => s + 1), 1000)
    setStage('rec')
  }

  // 선생님이 끝
  const finish = (recId: string) => {
    if (!recIdRef.current || recId !== recIdRef.current) return
    if (timerRef.current) { window.clearInterval(timerRef.current); timerRef.current = null }
    // 얼굴 분석 결과 먼저 보냄 (숫자만)
    const acc = accRef.current
    accRef.current = null
    void chRef.current?.send({ type: 'broadcast', event: 'face', payload: { recId, metrics: acc && acc.face > 5 ? faceResult(acc) : null } })
    if (recRef.current?.state === 'recording') recRef.current.stop()
    else { recIdRef.current = null; setQuestion(''); setLastSent(n => n + 1); setStage('ready') }
  }

  // 녹음 파일 올리고 선생님 화면에 알려 줌 (실패해도 선생님 노트북 녹음으로 저장됨)
  const upload = async (mimeType: string) => {
    const recId = recIdRef.current
    const me = uidRef.current
    if (!recId || !me) return
    setStage('upload')
    const ext = mimeType.includes('mp4') ? 'mp4' : 'webm'
    const blob = new Blob(chunksRef.current, { type: mimeType || `audio/${ext}` })
    const path = `${me}/${recId}.${ext}`
    let ok = false
    try {
      const { error } = await supabase.storage.from('live-mock-audio').upload(path, blob, { contentType: blob.type, upsert: true })
      ok = !error
      if (error) console.error('[현장 면접] 업로드 실패', error)
    } catch (e) {
      console.error('[현장 면접] 업로드 실패', e)
    }
    void chRef.current?.send({ type: 'broadcast', event: 'uploaded', payload: { recId, path: ok ? path : null, startedAt: startedAtRef.current } })
    recIdRef.current = null
    recRef.current = null
    setQuestion('')
    if (ok) setLastSent(n => n + 1)
    setStage('ready')
  }

  // 카메라·마이크 켜고 대기
  const enable = async () => {
    if (!uid) { setMsg('로그인 정보를 확인할 수 없어요. 다시 로그인해 주세요.'); setStage('err'); return }
    const audio = { echoCancellation: true, noiseSuppression: true }
    const video = { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }
    try {
      streamRef.current = await navigator.mediaDevices.getUserMedia({ audio, video })
    } catch {
      try {
        streamRef.current = await navigator.mediaDevices.getUserMedia({ audio })   // 카메라 거절 → 소리만
      } catch {
        setMsg('카메라·마이크를 쓸 수 없어요. 주소창 왼쪽(아이폰은 aA 버튼) → 카메라·마이크 허용으로 바꾼 뒤 다시 눌러 주세요.')
        setStage('err')
        return
      }
    }
    await keepAwake()
    const ch = supabase.channel(`live-mock-${uid}`, { config: { broadcast: { self: false }, presence: { key: 'student' } } })
    ch.on('presence', { event: 'sync' }, () => {
      const st = ch.presenceState() as Record<string, any[]>
      setTeacher(!!st.teacher?.length)
    })
    ch.on('broadcast', { event: 'start' }, ({ payload }: any) => begin(payload))
    ch.on('broadcast', { event: 'stop' }, ({ payload }: any) => finish(String(payload?.recId ?? '')))
    ch.subscribe((status: string) => {
      if (status === 'SUBSCRIBED') void ch.track({ role: 'student', mic: true, face: !!streamRef.current?.getVideoTracks().length })
    })
    chRef.current = ch
    setStage('ready')
    window.setTimeout(() => { void startFaceLoop() }, 0)
  }

  const mmss = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`
  const dark = stage === 'rec'
  const showCam = stage === 'ready' || stage === 'rec' || stage === 'upload'

  return (
    <div className="fixed inset-0 z-[100] flex flex-col font-sans overflow-y-auto"
      style={{ background: dark ? '#0F172A' : '#F8FAFC', color: dark ? '#fff' : '#0F172A' }}>
      <div className="flex items-center justify-between px-5 pt-5">
        <div className="text-[16px] font-extrabold">현장 면접</div>
        {stage !== 'rec' && stage !== 'upload' && (
          <button onClick={onClose} className="h-10 px-4 rounded-xl border text-[14px] font-semibold"
            style={{ borderColor: '#CBD5E1', color: '#475569', background: '#fff' }}>나가기</button>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center justify-center px-6 py-4 text-center gap-4">
        {/* 카메라 + 초록 윤곽선 (거울처럼 좌우 반전) */}
        <div className="relative w-full max-w-[360px] aspect-[4/3] rounded-2xl overflow-hidden bg-black"
          style={{ display: showCam && cam !== 'fail' ? 'block' : 'none' }}>
          <video ref={videoRef} playsInline muted autoPlay className="absolute inset-0 w-full h-full object-cover" style={{ transform: 'scaleX(-1)' }} />
          <canvas ref={canvasRef} className="absolute inset-0 w-full h-full object-cover" style={{ transform: 'scaleX(-1)' }} />
          <div className="absolute left-2 top-2 text-[11px] font-bold px-2 py-1 rounded-md"
            style={{ background: 'rgba(15,23,42,.65)', color: cam === 'on' && faceSeen ? '#4ADE80' : '#FCD34D' }}>
            {cam === 'loading' ? '얼굴 인식 준비 중… (처음엔 10~20초)' : cam === 'on' ? (faceSeen ? '얼굴 인식 중' : '얼굴이 안 보여요') : ''}
          </div>
          {needTap && (
            <button onClick={() => { void videoRef.current?.play(); setNeedTap(false) }}
              className="absolute inset-0 flex items-center justify-center text-white text-[16px] font-bold"
              style={{ background: 'rgba(15,23,42,.55)' }}>
              화면을 한 번 눌러 주세요
            </button>
          )}
        </div>
        {showCam && cam === 'fail' && (
          <div className="w-full max-w-[360px] rounded-xl px-3 py-2.5 text-[12.5px] leading-[1.6] text-left" style={{ background: '#FFF7ED', color: '#9A3412' }}>
            {camErr || '얼굴 인식을 쓸 수 없어요'} · 대답 녹음은 그대로 돼요<br />
            <button onClick={() => { setCamErr(''); void startFaceLoop() }} className="mt-1 font-bold underline">얼굴 인식 다시 시도</button>
          </div>
        )}

        {stage === 'ask' && (
          <>
            <div className="w-20 h-20 rounded-full flex items-center justify-center" style={{ background: THEME.accentBg, color: THEME.accent }}>
              <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" /></svg>
            </div>
            <div className="text-[22px] font-extrabold leading-[1.4]">현장 면접 대기</div>
            <div className="text-[15px] text-slate-600 leading-[1.7]">
              핸드폰을 내 얼굴 앞에 세워 두면<br />시선·표정을 분석해서 피드백에 넣어 줘요.<br />
              <span className="text-[13px] text-slate-500">영상은 저장되지 않고 숫자만 선생님께 가요.</span>
            </div>
            <button onClick={enable} className="w-full max-w-[320px] h-16 rounded-2xl text-white text-[18px] font-extrabold"
              style={{ background: THEME.accent, boxShadow: `0 6px 16px ${THEME.accentShadow}` }}>
              카메라·마이크 켜고 대기하기
            </button>
            <div className="text-[13px] text-slate-500">카메라·마이크를 물어보면 <b>허용</b>을 눌러 주세요</div>
          </>
        )}

        {stage === 'ready' && (
          <>
            <div className="flex items-center gap-2 text-[15px] font-bold" style={{ color: teacher ? '#047857' : '#92400E' }}>
              <span className="w-3 h-3 rounded-full" style={{ background: teacher ? '#10B981' : '#F59E0B' }} />
              {teacher ? '선생님과 연결됐어요' : '선생님 화면을 기다리는 중'}
            </div>
            <div className="text-[20px] font-extrabold leading-[1.4]">기다리는 동안<br />선생님을 바라봐 주세요</div>
            <div className="w-full max-w-[360px] rounded-2xl bg-white border border-slate-200 p-4 text-left text-[13.5px] text-slate-700 leading-[1.8]">
              · 핸드폰은 <b>거치대에 세워서</b> 얼굴 정면이 나오게 두세요<br />
              · 얼굴에 초록 선이 보이면 준비 끝이에요<br />
              · <b>화면을 켜 둔 채로</b>, 다른 앱으로 나가지 마세요<br />
              · <b>방해금지 모드</b>를 켜 두세요
            </div>
            {lastSent > 0 && <div className="text-[13px] text-slate-500">대답 {lastSent}개를 선생님께 보냈어요</div>}
          </>
        )}

        {stage === 'rec' && (
          <>
            <div className="flex items-center gap-2 text-[15px] font-bold text-red-300">
              <span className="w-3.5 h-3.5 rounded-full bg-red-500 animate-pulse" />
              면접 중 {mmss(sec)}
            </div>
            <div className="text-[24px] font-extrabold leading-[1.3]">선생님을 보고 대답하세요</div>
            {question && (
              <div className="w-full max-w-[380px] rounded-2xl p-4 text-left" style={{ background: 'rgba(255,255,255,0.08)' }}>
                <div className="text-[12px] font-bold text-slate-300 mb-1">질문</div>
                <div className="text-[17px] font-bold leading-[1.55]">{question}</div>
              </div>
            )}
            <div className="text-[13px] text-slate-400">선생님이 끝을 누르면 자동으로 멈춰요</div>
          </>
        )}

        {stage === 'upload' && (
          <>
            <div className="w-10 h-10 border-[3px] border-slate-200 border-t-blue-600 rounded-full animate-spin" />
            <div className="text-[18px] font-bold">대답을 보내는 중…</div>
          </>
        )}

        {stage === 'err' && (
          <>
            <div className="text-[18px] font-bold text-red-600">{msg}</div>
            <button onClick={() => setStage('ask')} className="h-12 px-6 rounded-xl text-white text-[15px] font-bold" style={{ background: THEME.accent }}>다시 하기</button>
          </>
        )}
      </div>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════
// 현장 면접 입장 — 로그인한 학생이 지원 대학 · 학과 · 전형을 고르고 입장
//   입장하면 학원 대기실 채널(live-mock-lobby-{학원 id})에 이름과 학교가 올라가고,
//   원장 진행 화면의 자리가 저절로 채워진다. 그다음은 원래 쓰던 카메라·마이크 대기 화면.
// ═══════════════════════════════════════════════════════════
function LiveJoin({ student, academyId, onClose }: { student: any; academyId?: string; onClose: () => void }) {
  const [idx, setIdx] = useState<Record<string, Record<string, Record<string, number>>>>({})
  const [loading, setLoading] = useState(true)
  const [univ, setUniv] = useState('')
  const [major, setMajor] = useState('')
  const [track, setTrack] = useState('')
  const [joined, setJoined] = useState(false)
  const [teacherOn, setTeacherOn] = useState(false)
  const [err, setErr] = useState('')
  const lobbyRef = useRef<any>(null)

  // 기출문제가 있는 대학 → 학과 → 전형 (원장 화면과 같은 목록)
  useEffect(() => {
    let alive = true
    void (async () => {
      const m: Record<string, Record<string, Record<string, number>>> = {}
      const add = (u: string, mj: string, t: string, n: number) => {
        if (!u || !mj) return
        m[u] ??= {}; m[u][mj] ??= {}
        m[u][mj][t || '전형 미지정'] = (m[u][mj][t || '전형 미지정'] ?? 0) + n
      }
      const { data: v, error: vErr } = await supabase.from('past_question_targets')
        .select('university, major, admission_type, n').range(0, 9999)
      if (!vErr && v) {
        v.forEach((r: any) => add((r.university ?? '').trim(), (r.major ?? '').trim(), (r.admission_type ?? '').trim(), Number(r.n) || 0))
      } else {
        for (let from = 0; from < 100000; from += 1000) {
          const { data, error } = await supabase.from('past_questions')
            .select('university, major, admission_type').range(from, from + 999)
          if (error || !data?.length) break
          data.forEach((r: any) => add((r.university ?? '').trim(), (r.major ?? '').trim(), (r.admission_type ?? '').trim(), 1))
          if (data.length < 1000) break
        }
      }
      if (!alive) return
      setIdx(m)
      setLoading(false)
    })()
    return () => { alive = false }
  }, [])

  // 나갈 때 대기실에서 빠짐
  useEffect(() => () => {
    if (lobbyRef.current) { void lobbyRef.current.untrack?.(); void supabase.removeChannel(lobbyRef.current) }
  }, [])

  const univs = useMemo(() => Object.keys(idx).sort((a, b) => a.localeCompare(b)), [idx])
  const majors = univ ? Object.keys(idx[univ] ?? {}).sort((a, b) => a.localeCompare(b)) : []
  const tracks = univ && major ? Object.keys(idx[univ]?.[major] ?? {}).sort((a, b) => a.localeCompare(b)) : []

  const enter = async () => {
    setErr('')
    if (!academyId) { setErr('학원 정보를 찾지 못했어요. 다시 로그인해 주세요.'); return }
    const { data: { user } } = await supabase.auth.getUser()
    if (!user) { setErr('로그인 정보를 확인할 수 없어요. 다시 로그인해 주세요.'); return }
    const ch = supabase.channel(`live-mock-lobby-${academyId}`, { config: { presence: { key: user.id } } })
    ch.on('presence', { event: 'sync' }, () => {
      const st = ch.presenceState() as Record<string, any[]>
      setTeacherOn(Object.values(st).some(list => list.some((x: any) => x.role === 'teacher')))
    })
    ch.subscribe((status: string) => {
      if (status === 'SUBSCRIBED') {
        void ch.track({
          role: 'student', id: user.id, name: student?.name ?? '', grade: student?.grade ?? '', school: student?.school ?? '',
          univ, major, track, at: Date.now(),
        })
      }
    })
    lobbyRef.current = ch
    setJoined(true)
  }

  // 입장 뒤 — 원래 쓰던 카메라·마이크 대기 화면 (위에 원장 화면 연결 상태만 살짝)
  if (joined) {
    return (
      <>
        <LiveStudentRoom onClose={onClose} />
        <div className="fixed left-1/2 -translate-x-1/2 bottom-4 z-[110] px-4 py-2 rounded-full text-[12.5px] font-bold shadow-lg"
          style={teacherOn ? { background: '#ECFDF5', color: '#047857' } : { background: '#FFFBEB', color: '#92400E' }}>
          {teacherOn ? `원장님 화면에 들어갔어요 · ${univ} ${major}` : '원장님 화면이 열리면 자동으로 들어가요'}
        </div>
      </>
    )
  }

  const sel = 'w-full h-14 rounded-xl border border-slate-300 bg-white px-4 text-[16px] disabled:bg-slate-50 disabled:text-slate-400'
  return (
    <div className="fixed inset-0 z-[100] flex flex-col font-sans overflow-y-auto" style={{ background: '#F8FAFC', color: '#0F172A' }}>
      <div className="flex items-center justify-between px-5 pt-5">
        <div className="text-[16px] font-extrabold">현장 면접 입장</div>
        <button onClick={onClose} className="h-10 px-4 rounded-xl border text-[14px] font-semibold"
          style={{ borderColor: '#CBD5E1', color: '#475569', background: '#fff' }}>나가기</button>
      </div>
      <div className="flex-1 w-full max-w-[420px] mx-auto px-5 py-5 flex flex-col gap-4">
        <div className="rounded-2xl bg-white border border-slate-200 px-5 py-5 flex flex-col gap-1.5">
          <div className="text-[13.5px] font-bold" style={{ color: THEME.accent }}>{student?.name ? `${student.name} 학생` : ''}</div>
          <div className="text-[21px] font-extrabold leading-[1.4]">오늘 면접 볼 학교를<br />골라 주세요</div>
          <div className="text-[14px] text-slate-500">고른 학교의 기출문제로 질문이 나와요.</div>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-[14px] font-semibold text-slate-600">지원 대학</span>
          <select value={univ} onChange={e => { setUniv(e.target.value); setMajor(''); setTrack('') }} disabled={loading} className={sel}>
            <option value="">{loading ? '대학 불러오는 중…' : `대학 선택 (${univs.length}곳)`}</option>
            {univs.map(u => <option key={u} value={u}>{u}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[14px] font-semibold text-slate-600">학과</span>
          <select value={major} onChange={e => { setMajor(e.target.value); setTrack('') }} disabled={!univ} className={sel}>
            <option value="">학과 선택</option>
            {majors.map(m => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1.5">
          <span className="text-[14px] font-semibold text-slate-600">전형</span>
          <select value={track} onChange={e => setTrack(e.target.value)} disabled={!major} className={sel}>
            <option value="">전형 전체</option>
            {tracks.map(t => <option key={t} value={t}>{t} (기출 {idx[univ][major][t]}개)</option>)}
          </select>
        </label>

        {err && <div className="rounded-xl px-4 py-3 text-[14px] bg-red-50 text-red-700">{err}</div>}
        <div className="flex-1" />
        <button onClick={enter} disabled={!univ || !major}
          className="w-full h-14 rounded-2xl text-white text-[17px] font-extrabold disabled:opacity-40"
          style={{ background: THEME.accent, boxShadow: `0 6px 16px ${THEME.accentShadow}` }}>
          입장하기
        </button>
      </div>
    </div>
  )
}

export default function MockExam({ student: studentProp }: { student?: any }) {
  const { data: myProfile } = useMyProfile()
  const student = myProfile || studentProp || {}
  const queryClient = useQueryClient()

  // 로그인한 학원명 (없으면 B-KURS로 폴백)
  const academy = useAtomValue(academyState)
  const academyName = academy?.academyName || 'B-KURS'

  const studentGrade = student?.grade || '고1'
  const [selGrade, setSelGrade] = useState(studentGrade)
  const [selExamId, setSelExamId] = useState<string | null>(null)
  const [activeSection, setActiveSection] = useState<'main' | 'major' | 'report'>('main')
  const [liveRoom, setLiveRoom] = useState(false)   // 현장 면접 대기 화면
  const [autoSelected, setAutoSelected] = useState(false)

  // ── 진행 상태 ──
  const [phase, setPhase] = useState<Phase>('before')
  const [mainIdx, setMainIdx] = useState(0)
  const [currentTailId, setCurrentTailId] = useState<string | null>(null)
  const [majorIdx, setMajorIdx] = useState(0)

  // ── 입력 상태 ──
  const [answerInput, setAnswerInput] = useState('')
  const [majorAnswerInput, setMajorAnswerInput] = useState('')

  // 🆕 학과 선택 모달 상태
  const [showMajorPicker, setShowMajorPicker] = useState(false)
  const [majorSearch, setMajorSearch] = useState('')
  const [pickedMajorId, setPickedMajorId] = useState<string | null>(null)
  const [pickedMajorName, setPickedMajorName] = useState<string>('')
  const [preparing, setPreparing] = useState(false)

  // ── 타이머 ──
  const [remainSec, setRemainSec] = useState(0)
  const [countdownSec, setCountdownSec] = useState(TAIL_COUNTDOWN_SEC)
  const questionStartRef = useRef<number>(0)
  const answerInputRef = useRef('')
  useEffect(() => { answerInputRef.current = answerInput }, [answerInput])

  // ── DB ──
  const { data: allExams = [] } = useMyMockExams()
  // 현장 모의면접 기록만 (학원에서 원장이 진행한 것) — 최근 것부터
  const liveExams = useMemo(
    () => (allExams as any[]).filter(e => e.live_at).sort((a, b) => String(b.live_at).localeCompare(String(a.live_at))),
    [allExams],
  )
  const liveIds = liveExams.map((e: any) => e.id).join(',')
  const { data: liveStat = {} } = useQuery({
    queryKey: ['my-live-mock-stat', liveIds],
    enabled: liveIds.length > 0,
    refetchInterval: 5000,
    queryFn: async () => {
      const { data } = await supabase.from('high_mock_exam_questions')
        .select('exam_id, level, answer_source, student_answer, feedback_sent_at')
        .in('exam_id', liveIds.split(','))
      const out: Record<string, { total: number; sent: number }> = {}
      ;(data ?? []).forEach((q: any) => {
        if (q.level !== 'main' || q.answer_source !== 'live' || !q.student_answer) return
        out[q.exam_id] ??= { total: 0, sent: 0 }
        out[q.exam_id].total += 1
        if (q.feedback_sent_at) out[q.exam_id].sent += 1
      })
      return out
    },
  })
  const selExam = useMemo(() => allExams.find(e => e.id === selExamId), [allExams, selExamId])
  const { data: questions = [] } = useMyMockExamQuestions(selExamId || undefined)
  const { data: majors = [] } = useMyMockExamMajor(selExamId || undefined)
  const { data: report } = useMyMockExamReport(selExamId || undefined)
  const { data: activeMajors = [] } = useActiveMajors()

  // ── Mutations ──
  const startExam = useStartMockExam()
  const submitQuestion = useSubmitQuestionAnswer()
  const submitMajor = useSubmitMajorAnswer()
  const submitExam = useSubmitMockExam()
  const generateTail = useGenerateMockTail()

  // ─────────────────────────────────────────────
  // 본 질문 5개 (Q1-Q5)
  // ─────────────────────────────────────────────
  const mains = useMemo(() => {
    return questions
      .filter(q => q.level === 'main')
      .sort((a, b) => a.order - b.order)
  }, [questions])

  const currentMain: MockExamQuestion | undefined = mains[mainIdx]

  const currentTail: MockExamQuestion | undefined = useMemo(() => {
    if (!currentTailId) return undefined
    return questions.find(q => q.id === currentTailId)
  }, [questions, currentTailId])

  const currentMajor = majors[majorIdx]

  const isQ1 = currentMain?.order === 1

  // 🆕 검색 필터링된 학과 목록
  const filteredMajors = useMemo(() => {
    const kw = majorSearch.trim().toLowerCase()
    if (!kw) return activeMajors
    return activeMajors.filter((m: any) => m.name.toLowerCase().includes(kw))
  }, [activeMajors, majorSearch])

  // ─────────────────────────────────────────────
  // 자동 학년 선택
  // ─────────────────────────────────────────────
  useEffect(() => {
    if (autoSelected || allExams.length === 0) return
    const myGradeExams = allExams.filter(e => e.grade === studentGrade)
    if (myGradeExams.length === 0) {
      const latest = allExams[allExams.length - 1]
      if (latest) setSelGrade(latest.grade)
    }
    setAutoSelected(true)
  }, [allExams, studentGrade, autoSelected])

  // ─────────────────────────────────────────────
  // 회차/학년 바뀌면 리셋
  // ─────────────────────────────────────────────
  useEffect(() => {
    setSelExamId(null)
    setPhase('before')
    setMainIdx(0)
    setCurrentTailId(null)
    setMajorIdx(0)
    setAnswerInput('')
    setMajorAnswerInput('')
  }, [selGrade])

  useEffect(() => {
    setMainIdx(0)
    setCurrentTailId(null)
    setMajorIdx(0)
    setAnswerInput('')
    setMajorAnswerInput('')
    setPhase(selExam?.status === 'in_progress' ? 'interview' : 'before')
  }, [selExamId])

  // ─────────────────────────────────────────────
  // 진행 중일 때 답변 안 한 첫 본 질문으로 점프
  // ─────────────────────────────────────────────
  useEffect(() => {
    if (selExam?.status !== 'in_progress') return
    if (phase !== 'interview') return
    if (mains.length === 0) return

    const firstUnansweredMainIdx = mains.findIndex(m => !m.student_answer)
    if (firstUnansweredMainIdx === -1) {
      setPhase('interlude')
      return
    }
    if (mainIdx === 0 && firstUnansweredMainIdx > 0) {
      setMainIdx(firstUnansweredMainIdx)
    }
  }, [selExam?.status, mains, phase])

  // ═══════════════════════════════════════════════════════════
  // 타이머: 본 질문 (interview phase)
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (phase !== 'interview' || !currentMain) return
    if (currentMain.student_answer) return

    const limit = currentMain.time_limit_sec ?? DEFAULT_MAIN_TIME
    const startTime = Date.now()
    setRemainSec(limit)
    setAnswerInput('')
    answerInputRef.current = ''
    questionStartRef.current = startTime

    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000)
      const remain = Math.max(0, limit - elapsed)
      setRemainSec(remain)
      if (remain === 0) {
        clearInterval(interval)
        submitMainAndContinue(true, answerInputRef.current, limit)
      }
    }, 1000)

    return () => clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, currentMain?.id])

  // ═══════════════════════════════════════════════════════════
  // 타이머: 꼬리질문 (tail-answer phase)
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (phase !== 'tail-answer' || !currentTail) return
    if (currentTail.student_answer) return

    const limit = currentTail.time_limit_sec ?? DEFAULT_TAIL_TIME
    const startTime = Date.now()
    setRemainSec(limit)
    setAnswerInput('')
    answerInputRef.current = ''
    questionStartRef.current = startTime

    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000)
      const remain = Math.max(0, limit - elapsed)
      setRemainSec(remain)
      if (remain === 0) {
        clearInterval(interval)
        submitTailAndContinue(true, answerInputRef.current, limit)
      }
    }, 1000)

    return () => clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, currentTail?.id])

  // ═══════════════════════════════════════════════════════════
  // 타이머: 꼬리 등장 후 3초 카운트다운
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (phase !== 'tail-countdown') return

    let cancelled = false
    setCountdownSec(TAIL_COUNTDOWN_SEC)

    const tick = (n: number) => {
      if (cancelled) return
      setCountdownSec(n)
      if (n <= 0) {
        setPhase('tail-answer')
        return
      }
      setTimeout(() => tick(n - 1), 1000)
    }

    setTimeout(() => tick(TAIL_COUNTDOWN_SEC - 1), 1000)

    return () => { cancelled = true }
  }, [phase])

  // ═══════════════════════════════════════════════════════════
  // 타이머: 전공특화 (major phase)
  // ═══════════════════════════════════════════════════════════
  useEffect(() => {
    if (phase !== 'major' || !currentMajor) return
    if (currentMajor.student_answer) return

    const limit = currentMajor.time_limit_sec ?? DEFAULT_MAJOR_SUB_TIME
    const startTime = Date.now()
    setRemainSec(limit)
    setMajorAnswerInput('')
    questionStartRef.current = startTime

    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTime) / 1000)
      const remain = Math.max(0, limit - elapsed)
      setRemainSec(remain)
      if (remain === 0) {
        clearInterval(interval)
        goNextMajor()
      }
    }, 1000)

    return () => clearInterval(interval)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, currentMajor?.id])

  // ═══════════════════════════════════════════════════════════
  // 본 질문 답변 → 저장 → 다음 단계
  // ═══════════════════════════════════════════════════════════
  const submitMainAndContinue = async (auto: boolean, currentVal: string, limit: number) => {
    if (!currentMain) return
    const val = (currentVal ?? '').trim()
    if (!val && !auto) return

    if (!currentMain.student_answer) {
      const elapsedSec = Math.floor((Date.now() - questionStartRef.current) / 1000)
      try {
        await submitQuestion.mutateAsync({
          questionId: currentMain.id,
          answer: val || '(시간 초과)',
          timeSpentSec: Math.max(0, Math.min(limit, elapsedSec)),
        })
      } catch (e) {
        console.error('본 질문 답변 저장 실패:', e)
      }
    }

    setAnswerInput('')
    answerInputRef.current = ''

    if (currentMain.order === 1) {
      goNextMain()
      return
    }

    const ans = val || '(학생이 시간 내 답변하지 못했습니다)'
    setPhase('tail-loading')
    try {
      const tail = await generateTail.mutateAsync({
        examId: currentMain.exam_id,
        studentId: currentMain.student_id,
        mainOrder: currentMain.order,
        mainQuestionId: currentMain.id,
        mainQuestionText: currentMain.question_text,
        studentAnswer: ans,
        questionType: currentMain.type,
        targetUniversity: selExam?.target_university,
        targetDepartment: selExam?.target_department,
      })
      setCurrentTailId(tail.id)
      setPhase('tail-countdown')
    } catch (e: any) {
      console.error('꼬리 생성 실패:', e)
      alert(`꼬리질문 생성 실패: ${e.message || e}\n\n다음 질문으로 넘어갈게요.`)
      goNextMain()
    }
  }

  const handleSubmitMainAnswer = async () => {
    if (!currentMain) return
    const limit = currentMain.time_limit_sec ?? DEFAULT_MAIN_TIME
    await submitMainAndContinue(false, answerInputRef.current, limit)
  }

  // ═══════════════════════════════════════════════════════════
  // 꼬리질문 답변 → 저장 → 다음 본 질문
  // ═══════════════════════════════════════════════════════════
  const submitTailAndContinue = async (auto: boolean, currentVal: string, limit: number) => {
    if (!currentTail) return
    const val = (currentVal ?? '').trim()
    if (!val && !auto) return

    if (!currentTail.student_answer) {
      const elapsedSec = Math.floor((Date.now() - questionStartRef.current) / 1000)
      try {
        await submitQuestion.mutateAsync({
          questionId: currentTail.id,
          answer: val || '(시간 초과)',
          timeSpentSec: Math.max(0, Math.min(limit, elapsedSec)),
        })
      } catch (e) {
        console.error('꼬리 답변 저장 실패:', e)
      }
    }

    setAnswerInput('')
    answerInputRef.current = ''
    setCurrentTailId(null)
    goNextMain()
  }

  const handleSubmitTailAnswer = async () => {
    if (!currentTail) return
    const limit = currentTail.time_limit_sec ?? DEFAULT_TAIL_TIME
    await submitTailAndContinue(false, answerInputRef.current, limit)
  }

  // ═══════════════════════════════════════════════════════════
  // 다음 본 질문으로
  // ═══════════════════════════════════════════════════════════
  const goNextMain = () => {
    if (mainIdx + 1 >= mains.length) {
      setPhase('interlude')
    } else {
      setMainIdx(mainIdx + 1)
      setPhase('interview')
    }
  }

  // ═══════════════════════════════════════════════════════════
  // 전공특화
  // ═══════════════════════════════════════════════════════════
  const goNextMajor = () => {
    if (!currentMajor) return
    const val = majorAnswerInput.trim()
    if (val && !currentMajor.student_answer) {
      submitMajor.mutate({ questionId: currentMajor.id, answer: val })
    }
    setMajorAnswerInput('')

    if (majorIdx + 1 >= majors.length) {
      if (selExam) {
        submitExam.mutate(selExam.id, {
          onSuccess: () => setPhase('done'),
        })
      }
    } else {
      setMajorIdx(majorIdx + 1)
    }
  }

  const handleStartMajor = () => {
    setPhase('major')
    setMajorIdx(0)
  }

  // ═══════════════════════════════════════════════════════════
  // 🆕 학과 선택 → 전공특화 문제 추출 → INSERT
  // ═══════════════════════════════════════════════════════════
  const prepareMajorQuestions = async (
    examId: string,
    studentId: string,
    grade: string,
    majorId: string,
    majorName: string
  ) => {
    // 1) 해당 학과 + 학년의 chapter 조회
    const gradeNum = grade === '고1' ? 1 : grade === '고2' ? 2 : 3
    const { data: chapters, error: chErr } = await supabase
      .from('high_major_chapter')
      .select('id')
      .eq('major_id', majorId)
      .eq('grade', gradeNum)
      .eq('is_active', true)
    if (chErr) throw chErr
    if (!chapters || chapters.length === 0) {
      throw new Error(`${majorName} ${grade} 챕터가 등록되지 않았어요. 선생님께 문의해주세요.`)
    }
    const chapterIds = chapters.map(c => c.id)

    // 2) 객관식 7개 + 주관식 3개 랜덤 추출
    const { data: objList, error: objErr } = await supabase
      .from('high_major_question')
      .select('id, question_text, choice_a, choice_b, choice_c, choice_d, choice_e, correct_answer, explanation')
      .in('chapter_id', chapterIds)
      .eq('question_type', 'objective')
      .eq('is_active', true)
    if (objErr) throw objErr

    const { data: subList, error: subErr } = await supabase
      .from('high_major_question')
      .select('id, question_text, correct_answer, explanation')
      .in('chapter_id', chapterIds)
      .eq('question_type', 'subjective')
      .eq('is_active', true)
    if (subErr) throw subErr

    if (!objList || objList.length < 7) {
      throw new Error(`${majorName} ${grade} 객관식 문제가 부족해요 (${objList?.length || 0}/7). 선생님께 문의해주세요.`)
    }
    if (!subList || subList.length < 3) {
      throw new Error(`${majorName} ${grade} 주관식 문제가 부족해요 (${subList?.length || 0}/3). 선생님께 문의해주세요.`)
    }

    // Fisher-Yates shuffle
    const shuffle = <T,>(arr: T[]): T[] => {
      const a = [...arr]
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[a[i], a[j]] = [a[j], a[i]]
      }
      return a
    }
    const pickedObj = shuffle(objList).slice(0, 7)
    const pickedSub = shuffle(subList).slice(0, 3)

    // 3) 기존 majors 삭제 (혹시 모를 잔여 데이터 정리)
    const { error: delErr } = await supabase
      .from('high_mock_exam_major')
      .delete()
      .eq('exam_id', examId)
    if (delErr) throw delErr

    // 4) high_mock_exam_major INSERT
    const choiceLabels = ['A', 'B', 'C', 'D', 'E']
    const rows: any[] = []

    pickedObj.forEach((q, idx) => {
      const options = [q.choice_a, q.choice_b, q.choice_c, q.choice_d, q.choice_e].filter(
        (c) => c !== null && c !== undefined && c !== ''
      )
      const correctIndex = choiceLabels.indexOf(q.correct_answer)
      rows.push({
        exam_id: examId,
        student_id: studentId,
        order: idx + 1,
        question_text: q.question_text,
        correct_answer: q.correct_answer,
        question_type: 'objective',
        options,
        correct_index: correctIndex >= 0 ? correctIndex : null,
        time_limit_sec: DEFAULT_MAJOR_OBJ_TIME,
        explanation: q.explanation,
      })
    })

    pickedSub.forEach((q, idx) => {
      rows.push({
        exam_id: examId,
        student_id: studentId,
        order: 7 + idx + 1, // 8, 9, 10
        question_text: q.question_text,
        correct_answer: q.correct_answer,
        question_type: 'subjective',
        options: null,
        correct_index: null,
        time_limit_sec: DEFAULT_MAJOR_SUB_TIME,
        explanation: q.explanation,
      })
    })

    const { error: insErr } = await supabase
      .from('high_mock_exam_major')
      .insert(rows)
    if (insErr) throw insErr

    // 5) high_mock_exam.target_department 업데이트
    const { error: updErr } = await supabase
      .from('high_mock_exam')
      .update({ target_department: majorName })
      .eq('id', examId)
    if (updErr) throw updErr
  }

  // ═══════════════════════════════════════════════════════════
  // 🆕 시험 시작 버튼 클릭 → 학과 선택 모달 띄우기
  // ═══════════════════════════════════════════════════════════
  const handleStart = () => {
    if (!selExam) return
    if (mains.length === 0) {
      alert('아직 면접 질문이 준비되지 않았어요. 잠시 후 다시 시도해주세요.')
      return
    }
    // 학과 선택 모달 오픈
    setMajorSearch('')
    setPickedMajorId(null)
    setPickedMajorName('')
    setShowMajorPicker(true)
  }

  // 🆕 학과 선택 후 실제 시험 시작
  const handleConfirmMajorAndStart = async () => {
    if (!selExam || !pickedMajorId || !pickedMajorName) return
    if (!student?.id) {
      alert('로그인 정보를 확인할 수 없어요. 새로고침 후 다시 시도해주세요.')
      return
    }

    if (!window.confirm(
      `📚 선택한 학과: ${pickedMajorName}\n\n` +
      `면접 모의고사를 시작합니다!\n\n` +
      `【1단계】 면접 질문\n` +
      `• 본 질문 ${mains.length}개 (각 ${DEFAULT_MAIN_TIME / 60}분)\n` +
      `• Q2부터는 답변 후 AI 면접관이 꼬리질문 1개씩 (${DEFAULT_TAIL_TIME}초)\n\n` +
      `【2단계】 전공특화 (${pickedMajorName})\n` +
      `• 객관식 7문제 (각 ${DEFAULT_MAJOR_OBJ_TIME}초) + 주관식 3문제 (각 ${DEFAULT_MAJOR_SUB_TIME / 60}분)\n\n` +
      `⚠️ 시간이 끝나면 자동으로 다음으로 넘어가요.\n` +
      `중간에 멈출 수 없으니 집중해서 답변해주세요!`
    )) return

    setPreparing(true)
    try {
      // 1) 학과 기반 전공특화 문제 추출/INSERT
      await prepareMajorQuestions(
        selExam.id,
        student.id,
        selExam.grade,
        pickedMajorId,
        pickedMajorName,
      )

      // 2) 캐시 무효화 (majors, exams 재조회)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['my-mock-exam-major'] }),
        queryClient.invalidateQueries({ queryKey: ['my-mock-exams'] }),
      ])

      // 3) 시험 시작 (status: open → in_progress)
      startExam.mutate(selExam.id, {
        onSuccess: () => {
          setShowMajorPicker(false)
          setPhase('interview')
          setMainIdx(0)
        },
        onError: (e: any) => {
          alert(`시험 시작 실패: ${e.message || e}`)
        },
      })
    } catch (e: any) {
      console.error('전공특화 문제 준비 실패:', e)
      alert(`전공특화 문제 준비 실패\n\n${e.message || e}`)
    } finally {
      setPreparing(false)
    }
  }

  const formatTime = (sec: number) => {
    const m = Math.floor(sec / 60)
    const s = sec % 60
    return `${m}:${String(s).padStart(2, '0')}`
  }

  // ═══════════════════════════════════════════════════════════
  // PDF 다운로드 (기존 그대로)
  // ═══════════════════════════════════════════════════════════
  const handleDownloadPdf = () => {
    const reportEl = document.getElementById('premium-report-content')
    if (!reportEl) return

    const iframe = document.createElement('iframe')
    iframe.style.position = 'fixed'
    iframe.style.right = '0'
    iframe.style.bottom = '0'
    iframe.style.width = '0'
    iframe.style.height = '0'
    iframe.style.border = '0'
    document.body.appendChild(iframe)

    const iframeDoc = iframe.contentWindow?.document
    if (!iframeDoc) return

    const styles = Array.from(document.querySelectorAll('style, link[rel="stylesheet"]'))
      .map(el => el.outerHTML)
      .join('\n')

    iframeDoc.open()
    iframeDoc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>면접 모의고사 리포트 - ${student?.name || ''}</title>
          ${styles}
          <style>
            body { margin: 0; padding: 20px; background: #F8FAFC; }
            @page { size: A4; margin: 10mm; }
          </style>
        </head>
        <body>
          ${reportEl.innerHTML}
        </body>
      </html>
    `)
    iframeDoc.close()

    setTimeout(() => {
      iframe.contentWindow?.focus()
      iframe.contentWindow?.print()
      setTimeout(() => {
        document.body.removeChild(iframe)
      }, 1000)
    }, 500)
  }

  // ═══════════════════════════════════════════════════════════
  // 파생 상태
  // ═══════════════════════════════════════════════════════════
  const isDone = selExam?.status === 'submitted' || selExam?.status === 'analyzed'
  const progressNum = mainIdx + 1
  const progressDen = mains.length

  const orderedInterview = useMemo(() => {
    const result: MockExamQuestion[] = []
    for (const m of mains) {
      result.push(m)
      const tails = questions
        .filter(q => q.parent_id === m.id)
        .sort((a, b) => (a.tail_index || 0) - (b.tail_index || 0))
      result.push(...tails)
    }
    return result
  }, [questions, mains])

  const answeredInterview = orderedInterview.filter(q => q.student_answer).length
  // 원장님이 학원에서 녹음으로 진행한 회차 — 학생이 직접 시험을 시작하지 않음
  const liveMode = !!(selExam as any)?.live_at || questions.some(q => (q as any).answer_source === 'live')
  const answeredMajor = majors.filter(m => m.student_answer).length

  return (
    <div className="flex flex-col h-full overflow-hidden px-6 py-5 gap-4">
      {liveRoom && <LiveJoin student={student} academyId={academy?.academyId} onClose={() => setLiveRoom(false)} />}

      {/* 현장 면접 대기 — 학원에서 선생님과 면접 볼 때 내 핸드폰으로 녹음 */}
      {!selExamId && (
        <button onClick={() => setLiveRoom(true)}
          className="flex-shrink-0 w-full rounded-2xl px-5 py-4 flex items-center gap-4 text-left text-white"
          style={{ background: '#0F172A' }}>
          <span className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0" style={{ background: THEME.accent }}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0" /><path d="M12 18v3" /></svg>
          </span>
          <span className="flex-1">
            <span className="block text-[16px] font-extrabold">현장 면접 대기</span>
            <span className="block text-[12.5px] text-slate-300 mt-0.5">학원에서 선생님과 모의면접 할 때 눌러 주세요. 내 기기로 대답이 녹음돼요.</span>
          </span>
          <span className="text-[20px] text-slate-400">›</span>
        </button>
      )}

      {!selExamId ? (
        <div className="flex-1 overflow-y-auto flex flex-col gap-3">
          <div className="flex items-baseline justify-between gap-2 px-1">
            <div className="text-[15px] font-extrabold text-ink">내 현장 모의면접 기록</div>
            {liveExams.length > 0 && <div className="text-[12px] text-ink-muted">{liveExams.length}번</div>}
          </div>
          {liveExams.length === 0 ? (
            <div className="bg-white border border-line rounded-2xl flex flex-col items-center justify-center py-14 text-center gap-2">
              <div className="text-[15px] font-bold text-ink">아직 현장 모의면접 기록이 없어요</div>
              <div className="text-[12.5px] text-ink-secondary">학원에서 모의면접을 보면 선생님 피드백이 여기에 쌓여요.</div>
            </div>
          ) : (
            liveExams.map((exam: any) => {
              const st = liveStat[exam.id] ?? { total: 0, sent: 0 }
              const waiting = st.total - st.sent
              return (
                <button key={exam.id} onClick={() => { setSelExamId(exam.id); setActiveSection('main') }}
                  className="bg-white border border-line rounded-2xl px-5 py-4 text-left hover:shadow-md transition-all flex items-center gap-4">
                  <div className="flex-1 min-w-0">
                    <div className="text-[16px] font-extrabold text-ink">{exam.period}</div>
                    <div className="text-[12.5px] text-ink-secondary mt-1 truncate">
                      {[exam.target_univ, exam.target_major, exam.interview_type].filter(Boolean).join(' · ') || '현장 모의면접'}
                      {st.total ? ` · 질문 ${st.total}개` : ''}
                    </div>
                  </div>
                  {st.sent > 0 ? (
                    <span className="text-[12px] font-bold px-3 py-1 rounded-full flex-shrink-0" style={{ background: THEME.accentBg, color: THEME.accent }}>
                      피드백 {st.sent}개 도착
                    </span>
                  ) : st.total > 0 ? (
                    <span className="text-[12px] font-bold px-3 py-1 rounded-full flex-shrink-0 bg-amber-50 text-amber-800">선생님 확인 중</span>
                  ) : (
                    <span className="text-[12px] font-semibold px-3 py-1 rounded-full flex-shrink-0 bg-gray-100 text-ink-muted">진행 전</span>
                  )}
                  {waiting > 0 && st.sent > 0 && <span className="text-[11px] text-ink-muted flex-shrink-0">확인 중 {waiting}</span>}
                </button>
              )
            })
          )}
        </div>
      ) : (
        <>
          {/* 헤더 */}
          <div className="flex items-center justify-between flex-shrink-0 gap-3 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={() => setSelExamId(null)} className="text-[11px] font-semibold text-ink-secondary hover:text-ink">
                ← 기록 목록
              </button>
              <span className="text-ink-muted">|</span>
              <div className="text-[14px] font-extrabold text-ink">📅 {selExam?.grade} · {selExam?.period}</div>
              <span
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                style={{ background: getStatusLabel(selExam?.status || '').bg, color: getStatusLabel(selExam?.status || '').color }}
              >
                {getStatusLabel(selExam?.status || '').label}
              </span>
              {liveMode && (
                <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-slate-900 text-white">🎤 현장 모의면접</span>
              )}
              {selExam?.target_department && (
                <span
                  className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                  style={{ background: THEME.accentBg, color: THEME.accentDark, border: `1px solid ${THEME.accentBorder}60` }}
                >
                  🎓 {selExam.target_department}
                </span>
              )}
              {(phase === 'interview' || phase === 'tail-loading' || phase === 'tail-countdown' || phase === 'tail-answer' || phase === 'major') && (
                <span
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full"
                  style={{
                    background: phase === 'major' ? '#FEF3C7' : '#DBEAFE',
                    color: phase === 'major' ? '#92400E' : '#1E40AF',
                  }}
                >
                  {phase === 'major' ? '2단계 전공특화' : '1단계 면접'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              {selExam?.status === 'open' && phase === 'before' && !liveMode && (
                <button
                  onClick={handleStart}
                  disabled={startExam.isPending || preparing}
                  className="px-4 py-2 text-white rounded-lg text-[12px] font-bold disabled:opacity-50"
                  style={{ background: THEME.accent, boxShadow: `0 4px 12px ${THEME.accentShadow}` }}
                >
                  🚀 시험 시작
                </button>
              )}
              {(phase === 'interview' || phase === 'tail-answer' || phase === 'major') && (
                <div
                  className="px-4 py-2 rounded-lg font-extrabold text-[15px]"
                  style={{
                    background: '#FEE2E2',
                    color: '#DC2626',
                    border: '1px solid #FCA5A5',
                  }}
                >
                  ⏱️ {formatTime(remainSec)}
                </div>
              )}
              {isDone && (
                <div className="px-4 py-2 rounded-lg text-[12px] font-bold bg-purple-50 text-purple-700 border border-purple-200">
                  ✓ 시험 완료
                </div>
              )}
            </div>
          </div>

          {phase === 'before' || phase === 'done' || isDone ? (
            <div className="flex gap-1.5 flex-shrink-0">
              {[
                { key: 'main', label: liveMode ? `🎤 현장 면접 피드백 (${mains.filter(m => (m as any).feedback_sent_at).length})` : `📝 면접 (${answeredInterview}/${orderedInterview.length})` },
                { key: 'major', label: `🧠 전공특화 (${answeredMajor}/${majors.length})` },
                { key: 'report', label: '📊 리포트' },
              ].filter(tab => !liveMode || tab.key === 'main').map(tab => (
                <button
                  key={tab.key}
                  onClick={() => setActiveSection(tab.key as any)}
                  className="px-4 py-2 rounded-full text-[12px] border transition-all"
                  style={{
                    background: activeSection === tab.key ? THEME.accent : '#fff',
                    color: activeSection === tab.key ? '#fff' : '#6B7280',
                    borderColor: activeSection === tab.key ? THEME.accent : '#E5E7EB',
                    fontWeight: activeSection === tab.key ? 700 : 500,
                  }}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          ) : null}

          {/* [Phase: interview] 본 질문 답변 중 */}
          {phase === 'interview' && currentMain && (
            <div className="flex-1 overflow-hidden flex flex-col gap-3">
              <div className="bg-white border border-line rounded-xl p-3 flex-shrink-0">
                <div className="flex items-center justify-between mb-1.5">
                  <div className="text-[11px] font-bold text-ink-muted">1단계 면접 진행률</div>
                  <div className="text-[11px] font-bold text-ink">Q{progressNum} / {progressDen}</div>
                </div>
                <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${(progressNum / progressDen) * 100}%`, background: THEME.accent }} />
                </div>
              </div>

              <div className="flex-1 bg-white border border-line rounded-2xl flex flex-col overflow-hidden">
                <div className="px-5 py-4 border-b border-line flex-shrink-0">
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <span
                      className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                      style={{ color: THEME.accentDark, background: THEME.accentBg }}
                    >
                      Q{currentMain.order}
                    </span>
                    {currentMain.type && (
                      <span
                        className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full"
                        style={{
                          background: getTypeColor(currentMain.type).bg,
                          color: getTypeColor(currentMain.type).color,
                        }}
                      >
                        {currentMain.type}
                      </span>
                    )}
                    <span
                      className="text-[10px] font-bold px-2 py-0.5 rounded-full ml-auto"
                      style={{ background: '#DBEAFE', color: '#1E40AF' }}
                    >
                      본 질문 · {((currentMain.time_limit_sec ?? DEFAULT_MAIN_TIME)) / 60}분
                    </span>
                  </div>
                  <div className="text-[15px] font-bold text-ink leading-[1.6]">{currentMain.question_text}</div>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-3">
                  <textarea
                    value={answerInput}
                    onChange={e => setAnswerInput(e.target.value)}
                    placeholder="답변을 작성해주세요... (시간이 끝나면 자동으로 다음 단계로 넘어가요)"
                    rows={8}
                    autoFocus
                    className="w-full border border-line rounded-lg px-3 py-2.5 text-[13px] font-medium outline-none resize-none leading-[1.8]"
                    style={{ minHeight: '200px', borderColor: remainSec < 10 ? '#FCA5A5' : '#E5E7EB' }}
                  />
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-[11px] text-ink-muted">
                      {isQ1
                        ? '⚠️ 자기소개 답변 후 다음 질문으로 넘어가요'
                        : '⚠️ 답변 후 AI 면접관이 꼬리질문을 만들어요'}
                    </div>
                    <button
                      onClick={handleSubmitMainAnswer}
                      disabled={!answerInput.trim() || submitQuestion.isPending}
                      className="px-5 py-2 text-white rounded-lg text-[13px] font-bold disabled:opacity-50"
                      style={{ background: THEME.accent, boxShadow: `0 4px 12px ${THEME.accentShadow}` }}
                    >
                      {isQ1 ? '➡️ 다음 질문' : '🤖 답변 완료 (꼬리 받기)'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* [Phase: tail-loading] */}
          {phase === 'tail-loading' && (
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center max-w-md bg-white border border-line rounded-2xl p-12">
                <div className="text-6xl mb-5 animate-pulse">🧐</div>
                <div className="text-[20px] font-extrabold text-ink mb-2">면접관이 생각 중이에요...</div>
                <div className="text-[12px] text-ink-secondary leading-[1.8] mb-6">
                  방금 답변하신 내용을 분석해서<br />
                  꼬리질문을 만들고 있어요. 잠시만요!
                </div>
                <div className="flex justify-center gap-1.5">
                  <div className="w-2.5 h-2.5 rounded-full animate-bounce" style={{ background: THEME.accent, animationDelay: '0ms' }} />
                  <div className="w-2.5 h-2.5 rounded-full animate-bounce" style={{ background: THEME.accent, animationDelay: '150ms' }} />
                  <div className="w-2.5 h-2.5 rounded-full animate-bounce" style={{ background: THEME.accent, animationDelay: '300ms' }} />
                </div>
              </div>
            </div>
          )}

          {/* [Phase: tail-countdown] */}
          {phase === 'tail-countdown' && currentTail && (
            <div className="flex-1 flex items-center justify-center">
              <div className="max-w-2xl w-full bg-white border-2 rounded-2xl p-10" style={{ borderColor: THEME.accent, boxShadow: `0 12px 40px ${THEME.accentShadow}` }}>
                <div className="flex items-center gap-2 mb-4">
                  <span
                    className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                    style={{ color: THEME.accentDark, background: THEME.accentBg }}
                  >
                    🔗 꼬리질문
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-600 border border-purple-200">
                    AI 생성
                  </span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full ml-auto" style={{ background: '#FEF3C7', color: '#92400E' }}>
                    꼬리 · {(currentTail.time_limit_sec ?? DEFAULT_TAIL_TIME)}초
                  </span>
                </div>
                <div className="text-[18px] font-bold text-ink leading-[1.7] mb-8">
                  {currentTail.question_text}
                </div>
                <div className="flex items-center justify-center gap-3 py-4 bg-gray-50 rounded-xl">
                  <div className="text-[12px] font-bold text-ink-secondary">답변 시작까지</div>
                  <div className="text-[36px] font-black leading-none" style={{ color: THEME.accent, fontFamily: 'Georgia, serif' }}>
                    {countdownSec}
                  </div>
                  <div className="text-[12px] font-bold text-ink-secondary">초</div>
                </div>
              </div>
            </div>
          )}

          {/* [Phase: tail-answer] */}
          {phase === 'tail-answer' && currentTail && (
            <div className="flex-1 overflow-hidden flex flex-col gap-3">
              <div className="bg-white border border-line rounded-xl p-3 flex-shrink-0">
                <div className="flex items-center justify-between mb-1.5">
                  <div className="text-[11px] font-bold text-ink-muted">1단계 면접 진행률 (꼬리질문)</div>
                  <div className="text-[11px] font-bold text-ink">Q{progressNum} 꼬리</div>
                </div>
                <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${(progressNum / progressDen) * 100}%`, background: THEME.accent }} />
                </div>
              </div>

              <div className="flex-1 bg-white border border-line rounded-2xl flex flex-col overflow-hidden">
                <div className="px-5 py-4 border-b border-line flex-shrink-0" style={{ background: THEME.accentBg }}>
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <span
                      className="text-[11px] font-bold px-2.5 py-0.5 rounded-full"
                      style={{ color: THEME.accentDark, background: '#fff', border: `1px solid ${THEME.accentBorder}60` }}
                    >
                      🔗 꼬리질문 (Q{currentTail.order})
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-600 border border-purple-200">
                      AI 생성
                    </span>
                    <span
                      className="text-[10px] font-bold px-2 py-0.5 rounded-full ml-auto"
                      style={{ background: '#FEF3C7', color: '#92400E' }}
                    >
                      {currentTail.time_limit_sec ?? DEFAULT_TAIL_TIME}초
                    </span>
                  </div>
                  <div className="text-[15px] font-bold text-ink leading-[1.6]">{currentTail.question_text}</div>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-3">
                  <textarea
                    value={answerInput}
                    onChange={e => setAnswerInput(e.target.value)}
                    placeholder="꼬리질문에 답변해주세요..."
                    rows={6}
                    autoFocus
                    className="w-full border border-line rounded-lg px-3 py-2.5 text-[13px] font-medium outline-none resize-none leading-[1.8]"
                    style={{ minHeight: '160px', borderColor: remainSec < 10 ? '#FCA5A5' : '#E5E7EB' }}
                  />
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-[11px] text-ink-muted">⚠️ 시간이 끝나면 자동으로 다음 본 질문으로 넘어가요</div>
                    <button
                      onClick={handleSubmitTailAnswer}
                      disabled={!answerInput.trim() || submitQuestion.isPending}
                      className="px-5 py-2 text-white rounded-lg text-[13px] font-bold disabled:opacity-50"
                      style={{ background: THEME.accent, boxShadow: `0 4px 12px ${THEME.accentShadow}` }}
                    >
                      {mainIdx + 1 === mains.length ? '🎯 면접 완료 (전공특화로)' : '➡️ 다음 본 질문으로'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* [Phase: interlude] */}
          {phase === 'interlude' && (
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center max-w-lg bg-white border border-line rounded-2xl p-10">
                <div className="text-5xl mb-4">🎯</div>
                <div className="text-[18px] font-extrabold text-ink mb-2">1단계 면접 완료!</div>
                <div className="text-[12px] text-ink-secondary leading-[1.8] mb-5">
                  본 질문 {mains.length}개와 꼬리질문에 모두 답변했어요.<br />
                  이제 <strong>2단계 전공특화 문제</strong>를 진행할게요.
                </div>
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 mb-5 text-left">
                  <div className="text-[12px] font-bold text-amber-800 mb-2">📋 전공특화 안내 ({selExam?.target_department})</div>
                  <div className="text-[11px] text-amber-700 leading-[1.7]">
                    • 총 <strong>{majors.length}문제</strong> (객관식 7 + 주관식 3)<br />
                    • 객관식은 {DEFAULT_MAJOR_OBJ_TIME}초, 주관식은 {DEFAULT_MAJOR_SUB_TIME / 60}분 제한<br />
                    • 각 문제 시간 끝나면 자동 다음 진행<br />
                    • 모두 완료되면 시험이 제출돼요
                  </div>
                </div>
                <button
                  onClick={handleStartMajor}
                  className="px-6 py-3 text-white rounded-lg text-[14px] font-bold"
                  style={{ background: THEME.accent, boxShadow: `0 4px 12px ${THEME.accentShadow}` }}
                >
                  🧠 전공특화 시작
                </button>
              </div>
            </div>
          )}

          {/* [Phase: major] */}
          {phase === 'major' && currentMajor && (
            <div className="flex-1 overflow-hidden flex flex-col gap-3">
              <div className="bg-white border border-line rounded-xl p-3 flex-shrink-0">
                <div className="flex items-center justify-between mb-1.5">
                  <div className="text-[11px] font-bold text-amber-800">2단계 전공특화 진행률</div>
                  <div className="text-[11px] font-bold text-ink">{majorIdx + 1} / {majors.length}</div>
                </div>
                <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                  <div className="h-full rounded-full transition-all" style={{ width: `${((majorIdx + 1) / majors.length) * 100}%`, background: '#F59E0B' }} />
                </div>
              </div>

              <div className="flex-1 bg-white border border-line rounded-2xl flex flex-col overflow-hidden">
                <div className="px-5 py-4 border-b border-line flex-shrink-0">
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full text-amber-800 bg-amber-50 border border-amber-200">
                      전공특화 Q{majorIdx + 1}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full ml-auto bg-amber-50 text-amber-800">
                      {currentMajor.question_type === 'objective' ? `객관식 · ${DEFAULT_MAJOR_OBJ_TIME}초` : `주관식 · ${DEFAULT_MAJOR_SUB_TIME / 60}분`}
                    </span>
                  </div>
                  <div className="text-[15px] font-bold text-ink leading-[1.6]">{currentMajor.question_text}</div>
                </div>

                <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-3">
                  {currentMajor.question_type === 'objective' && currentMajor.options ? (
                    <div className="flex flex-col gap-2">
                      {currentMajor.options.map((opt: string, idx: number) => {
                        const isSelected = majorAnswerInput === String(idx)
                        return (
                          <button
                            key={idx}
                            onClick={() => setMajorAnswerInput(String(idx))}
                            className="text-left rounded-lg px-3 py-2 transition-all flex items-center gap-2"
                            style={{
                              border: `2px solid ${isSelected ? '#F59E0B' : '#E5E7EB'}`,
                              background: isSelected ? '#FFFBEB' : '#fff',
                              boxShadow: isSelected ? '0 2px 8px rgba(245, 158, 11, 0.2)' : 'none',
                            }}
                          >
                            <div
                              className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0 text-[11px] font-extrabold"
                              style={{
                                background: isSelected ? '#F59E0B' : '#F3F4F6',
                                color: isSelected ? '#fff' : '#6B7280',
                              }}
                            >
                              {['①', '②', '③', '④', '⑤'][idx]}
                            </div>
                            <div className="text-[12px] font-medium text-ink leading-[1.4] flex-1">
                              {opt}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  ) : (
                    <textarea
                      value={majorAnswerInput}
                      onChange={e => setMajorAnswerInput(e.target.value)}
                      placeholder="답변을 작성해주세요..."
                      rows={6}
                      autoFocus
                      className="w-full border border-line rounded-lg px-3 py-2.5 text-[13px] font-medium outline-none resize-none leading-[1.8]"
                      style={{ borderColor: remainSec < 10 ? '#FCA5A5' : '#E5E7EB' }}
                    />
                  )}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="text-[11px] text-ink-muted">⚠️ 시간이 끝나면 자동으로 다음 문제로 넘어가요</div>
                    <button
                      onClick={goNextMajor}
                      disabled={!majorAnswerInput.trim()}
                      className="px-5 py-2 text-white rounded-lg text-[13px] font-bold disabled:opacity-50"
                      style={{ background: '#F59E0B' }}
                    >
                      {majorIdx + 1 === majors.length ? '🎯 최종 제출' : '➡️ 다음 문제'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 보기 모드 (before / done / isDone) */}
          {(phase === 'before' || phase === 'done' || isDone) && (
            <>
              {activeSection === 'main' && liveMode && (
                <div className="flex-1 overflow-y-auto">
                  <LiveResultView mains={mains as any[]} questions={questions as any[]} />
                </div>
              )}
              {activeSection === 'main' && !liveMode && (
                <div className="flex-1 overflow-y-auto flex flex-col gap-3">
                  {phase === 'before' && !isDone && (
                    <div className="flex flex-col items-center justify-center py-10 text-center">
                      <div className="text-5xl mb-3">🎯</div>
                      <div className="text-[16px] font-bold text-ink mb-2">면접 모의고사 준비 완료</div>
                      <div className="text-[12px] text-ink-secondary leading-[1.8] mb-4 max-w-md">
                        본 질문 {mains.length}개 (Q1 자기소개 + Q2~Q5 답변 후 AI 꼬리질문)
                        <br />전공특화 10문제 (객관식 7 + 주관식 3) · 시간 끝나면 자동으로 다음으로
                      </div>
                      <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-4 py-3 mb-4 max-w-md">
                        ⚠️ 시작하면 <strong>중간에 멈출 수 없어요</strong>. 시작 전에 학과를 선택해주세요.
                      </div>
                    </div>
                  )}
                  {isDone && orderedInterview.map((q) => {
                    const isMain = q.level === 'main'
                    return (
                      <div key={q.id} className="bg-white border border-line rounded-xl p-4" style={{ marginLeft: isMain ? 0 : 24 }}>
                        <div className="flex items-center gap-2 mb-2 flex-wrap">
                          <span className="text-[10px] font-bold px-2 py-0.5 rounded-full" style={{ color: THEME.accentDark, background: isMain ? THEME.accentBg : '#fff', border: `1px solid ${THEME.accentBorder}60` }}>
                            {isMain ? `Q${q.order}` : `꼬리`}
                          </span>
                          {q.type && (
                            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full" style={{ background: getTypeColor(q.type).bg, color: getTypeColor(q.type).color }}>
                              {q.type}
                            </span>
                          )}
                          {q.ai_generated && (
                            <span className="text-[9px] font-bold text-purple-600 bg-purple-50 px-1.5 py-0.5 rounded-full">AI</span>
                          )}
                          {q.time_spent_sec !== null && q.time_spent_sec !== undefined && (
                            <span className="text-[10px] font-semibold text-ink-muted ml-auto">⏱️ {formatTime(q.time_spent_sec)} 사용</span>
                          )}
                        </div>
                        <div className={`${isMain ? 'text-[14px]' : 'text-[12px]'} font-bold text-ink mb-2 leading-[1.6]`}>{q.question_text}</div>
                        <div className="bg-gray-50 border border-line rounded-lg px-3 py-2.5 text-[13px] leading-[1.8] whitespace-pre-wrap" style={{ color: q.student_answer ? '#1a1a1a' : '#9CA3AF' }}>
                          {q.student_answer || '답변 없음'}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {activeSection === 'major' && (
                <div className="flex-1 overflow-y-auto flex flex-col gap-2.5">
                  {majors.length === 0 && phase === 'before' && (
                    <div className="flex flex-col items-center justify-center py-10 text-center text-ink-muted gap-2">
                      <div className="text-4xl">🎓</div>
                      <div className="text-[13px] font-bold text-ink">전공특화 문제는 시험 시작 시 학과 선택 후 생성됩니다</div>
                    </div>
                  )}
                  {majors.map((q, i) => (
                    <div key={q.id} className="bg-white border border-line rounded-xl p-4" style={{ borderColor: q.student_answer ? '#6EE7B7' : '#E5E7EB', background: q.student_answer ? '#F0FDF4' : '#fff' }}>
                      <div className="flex items-start gap-2 mb-2">
                        <span className="text-[11px] font-bold px-2 py-0.5 rounded-full flex-shrink-0 mt-0.5 text-amber-800 bg-amber-50 border border-amber-200">
                          Q{i + 1}
                        </span>
                        <span className="text-[13px] font-semibold text-ink leading-[1.5] flex-1">{q.question_text}</span>
                        {q.score !== null && (
                          <span className="text-[14px] font-extrabold" style={{ color: q.score === 100 ? '#059669' : q.score === 50 ? '#F97316' : '#EF4444' }}>
                            {q.score === 100 ? '○' : q.score === 50 ? '△' : '✕'}
                          </span>
                        )}
                      </div>
                      {q.student_answer ? (
                        <div className="bg-white border border-line rounded-md px-3 py-2 text-[12px] text-ink whitespace-pre-wrap leading-[1.7] mb-2">
                          {q.student_answer}
                        </div>
                      ) : (
                        <div className="text-[11px] text-ink-muted mb-2">답변 안 함</div>
                      )}
                      {q.score !== null && (
                        <div className="text-[11px] font-semibold text-green-700 bg-green-50 border border-green-200 px-3 py-1.5 rounded-md">
                          <span className="font-bold">✓ 정답: </span>{q.correct_answer}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {activeSection === 'report' && (
                <div className="flex-1 overflow-hidden bg-white border border-line rounded-2xl flex flex-col">
                  {!report ? (
                    <div className="flex-1 flex flex-col items-center justify-center gap-3 text-ink-muted py-10">
                      <div className="text-5xl">📋</div>
                      <div className="text-[14px] font-bold text-ink">아직 리포트가 없어요</div>
                      <div className="text-[12px] text-ink-secondary text-center">
                        시험 완료 후 선생님이 리포트를 생성해주면 여기서 확인할 수 있어요.
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="px-5 py-3 border-b border-line flex items-center justify-between flex-shrink-0 bg-white">
                        <div className="text-[13px] font-bold text-ink">📊 프리미엄 학부모 리포트</div>
                        <button
                          onClick={handleDownloadPdf}
                          className="px-4 py-2 text-white rounded-lg text-[12px] font-bold"
                          style={{ background: THEME.accent, boxShadow: `0 4px 12px ${THEME.accentShadow}` }}
                        >
                          🖨️ PDF 다운로드
                        </button>
                      </div>

                      <div className="flex-1 overflow-y-auto" style={{ background: 'linear-gradient(180deg, #F8FAFC 0%, #F1F5F9 100%)' }}>
                        <div id="premium-report-content" className="max-w-[860px] mx-auto py-8 px-5">

                          {/* 리포트 콘텐츠 - 기존 그대로 */}
                          <div
                            className="rounded-[32px] p-12 mb-8 text-white relative overflow-hidden"
                            style={{
                              background: `linear-gradient(135deg, #0F172A 0%, ${THEME.accentDark} 40%, ${THEME.accent} 100%)`,
                              boxShadow: '0 25px 80px rgba(15, 23, 42, 0.4)',
                              minHeight: '420px',
                            }}
                          >
                            <div className="absolute top-0 right-0 w-96 h-96 rounded-full opacity-10" style={{ background: 'radial-gradient(circle, #fff 0%, transparent 70%)', transform: 'translate(30%, -30%)' }} />
                            <div className="absolute bottom-0 left-0 w-80 h-80 rounded-full opacity-10" style={{ background: 'radial-gradient(circle, #60A5FA 0%, transparent 70%)', transform: 'translate(-20%, 40%)' }} />
                            <div className="absolute top-12 right-12 w-16 h-0.5" style={{ background: 'linear-gradient(90deg, #FCD34D, transparent)' }} />
                            <div className="absolute bottom-12 left-12 w-16 h-0.5" style={{ background: 'linear-gradient(90deg, transparent, #FCD34D)' }} />

                            <div className="relative z-10 flex flex-col h-full" style={{ minHeight: '380px' }}>
                              <div className="flex-1">
                                <div className="flex items-center gap-3 mb-8">
                                  <div className="w-10 h-0.5" style={{ background: '#FCD34D' }} />
                                  <div className="text-[10px] font-bold tracking-[6px]" style={{ color: '#FCD34D' }}>
                                    {academyName} · PREMIUM REPORT
                                  </div>
                                </div>
                                <div className="text-[11px] font-bold tracking-[3px] opacity-70 mb-4">
                                  모의면접 리포트 · {selExam?.grade} {selExam?.period}
                                </div>
                                <div className="text-[46px] font-black leading-[1.1] mb-3" style={{ fontFamily: 'Georgia, serif' }}>
                                  {student?.name}
                                </div>
                                <div className="text-[18px] font-light opacity-80 mb-10">
                                  학생의 성장 여정을 담았습니다
                                </div>
                              </div>
                              <div className="border-t border-white/20 pt-6 flex items-end justify-between flex-wrap gap-4">
                                <div className="grid grid-cols-3 gap-8 flex-1 min-w-[400px]">
                                  <div>
                                    <div className="text-[9px] font-bold tracking-[3px] opacity-60 mb-1.5">EXAM TYPE</div>
                                    <div className="text-[14px] font-bold">{selExam?.exam_type}</div>
                                  </div>
                                  <div>
                                    <div className="text-[9px] font-bold tracking-[3px] opacity-60 mb-1.5">LEVEL</div>
                                    <div className="text-[14px] font-bold">{selExam?.major_level}</div>
                                  </div>
                                  <div>
                                    <div className="text-[9px] font-bold tracking-[3px] opacity-60 mb-1.5">ISSUED</div>
                                    <div className="text-[14px] font-bold">
                                      {report.published_at ? new Date(report.published_at).toLocaleDateString('ko-KR') : '-'}
                                    </div>
                                  </div>
                                </div>
                                <div className="text-right">
                                  <div className="text-[9px] font-bold tracking-[3px] opacity-60 mb-1">OVERALL SCORE</div>
                                  <div className="flex items-baseline gap-1">
                                    <div className="text-[64px] font-black leading-none" style={{ fontFamily: 'Georgia, serif', color: '#FCD34D' }}>
                                      {report.scores?.total || 0}
                                    </div>
                                    <div className="text-[20px] font-bold opacity-60">/100</div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-5 gap-6 mb-8">
                            <div className="col-span-3 bg-white rounded-3xl p-7 shadow-sm border border-slate-100">
                              <div className="text-[10px] font-bold text-slate-400 tracking-[3px] uppercase mb-1">Performance Analysis</div>
                              <div className="text-[18px] font-extrabold text-slate-900 mb-4">3가지 영역 종합 분석</div>
                              {report.scores && (
                                <div style={{ width: '100%', height: 260, minHeight: 260 }}>
                                  <RadarChart
                                    width={400}
                                    height={260}
                                    data={[
                                      { area: '인성', score: report.scores['인성'] || 0, fullMark: 100 },
                                      { area: '전공적합성', score: report.scores['전공적합성'] || 0, fullMark: 100 },
                                      { area: '발전가능성', score: report.scores['발전가능성'] || 0, fullMark: 100 },
                                    ]}
                                    style={{ margin: '0 auto' }}
                                  >
                                    <PolarGrid stroke="#E2E8F0" />
                                    <PolarAngleAxis dataKey="area" tick={{ fill: '#475569', fontSize: 13, fontWeight: 700 }} />
                                    <PolarRadiusAxis angle={90} domain={[0, 100]} tick={{ fill: '#94A3B8', fontSize: 10 }} />
                                    <Radar name="점수" dataKey="score" stroke={THEME.accent} fill={THEME.accent} fillOpacity={0.4} strokeWidth={2} />
                                  </RadarChart>
                                </div>
                              )}
                            </div>

                            <div className="col-span-2 flex flex-col gap-3">
                              {report.scores && [
                                { name: '인성', score: report.scores['인성'] || 0, color: '#3B82F6', desc: 'Character' },
                                { name: '전공적합성', score: report.scores['전공적합성'] || 0, color: '#10B981', desc: 'Major Fit' },
                                { name: '발전가능성', score: report.scores['발전가능성'] || 0, color: '#F59E0B', desc: 'Potential' },
                              ].map(cat => (
                                <div key={cat.name} className="bg-white rounded-2xl p-5 shadow-sm border border-slate-100 flex-1 flex flex-col justify-center relative overflow-hidden">
                                  <div className="absolute top-0 left-0 w-1 h-full" style={{ background: cat.color }} />
                                  <div className="text-[9px] font-bold tracking-[3px] uppercase mb-1" style={{ color: cat.color }}>{cat.desc}</div>
                                  <div className="flex items-end justify-between">
                                    <div className="text-[13px] font-bold text-slate-700">{cat.name}</div>
                                    <div className="text-[28px] font-black leading-none" style={{ color: cat.color, fontFamily: 'Georgia, serif' }}>
                                      {cat.score}
                                    </div>
                                  </div>
                                  <div className="h-1.5 bg-slate-100 rounded-full mt-2 overflow-hidden">
                                    <div className="h-full rounded-full transition-all duration-700" style={{ width: `${cat.score}%`, background: `linear-gradient(90deg, ${cat.color}aa, ${cat.color})` }} />
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          {report.comparison_prev && (
                            <div className="bg-white rounded-3xl p-8 mb-8 shadow-sm border border-slate-100">
                              <div className="flex items-start justify-between mb-6 flex-wrap gap-4">
                                <div>
                                  <div className="text-[10px] font-bold text-slate-400 tracking-[3px] uppercase mb-1">Growth Trajectory</div>
                                  <div className="text-[20px] font-extrabold text-slate-900">성장 궤적</div>
                                </div>
                                <div className="px-5 py-3 rounded-2xl flex items-center gap-3" style={{ background: report.comparison_prev.diff >= 0 ? 'linear-gradient(135deg, #ECFDF5, #D1FAE5)' : 'linear-gradient(135deg, #FEE2E2, #FECACA)', border: `1px solid ${report.comparison_prev.diff >= 0 ? '#86EFAC' : '#FCA5A5'}` }}>
                                  <div className="text-[28px] leading-none">{report.comparison_prev.diff >= 0 ? '📈' : '📉'}</div>
                                  <div>
                                    <div className="text-[9px] font-bold tracking-[2px] uppercase" style={{ color: report.comparison_prev.diff >= 0 ? '#059669' : '#DC2626' }}>
                                      {report.comparison_prev.diff >= 0 ? 'improved' : 'decreased'}
                                    </div>
                                    <div className="text-[22px] font-black leading-none" style={{ color: report.comparison_prev.diff >= 0 ? '#059669' : '#DC2626', fontFamily: 'Georgia, serif' }}>
                                      {report.comparison_prev.diff >= 0 ? '+' : ''}{report.comparison_prev.diff}점
                                    </div>
                                  </div>
                                </div>
                              </div>
                              <div style={{ width: '100%', height: 200, minHeight: 200 }}>
                                <BarChart width={760} height={200} data={[{ name: '이전 회차', score: report.comparison_prev.prev_total }, { name: '이번 회차', score: report.comparison_prev.current_total }]} margin={{ top: 20, right: 30, left: 0, bottom: 5 }} style={{ margin: '0 auto' }}>
                                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                                  <XAxis dataKey="name" tick={{ fill: '#64748B', fontSize: 12, fontWeight: 700 }} />
                                  <YAxis domain={[0, 100]} tick={{ fill: '#94A3B8', fontSize: 11 }} />
                                  <Tooltip />
                                  <Bar dataKey="score" fill={THEME.accent} radius={[8, 8, 0, 0]} />
                                </BarChart>
                              </div>
                            </div>
                          )}

                          <div className="grid grid-cols-2 gap-6 mb-8">
                            {report.strengths && report.strengths.length > 0 && (
                              <div className="bg-white rounded-3xl p-7 shadow-sm border border-slate-100 relative overflow-hidden">
                                <div className="absolute top-0 left-0 w-full h-1" style={{ background: 'linear-gradient(90deg, #10B981, #34D399)' }} />
                                <div className="flex items-center gap-3 mb-5">
                                  <div className="w-12 h-12 rounded-2xl flex items-center justify-center text-[24px]" style={{ background: 'linear-gradient(135deg, #D1FAE5, #A7F3D0)' }}>💪</div>
                                  <div>
                                    <div className="text-[9px] font-bold text-green-700 tracking-[3px] uppercase">Strengths</div>
                                    <div className="text-[18px] font-extrabold text-green-800">강점 포인트</div>
                                  </div>
                                </div>
                                <div className="flex flex-col gap-3">
                                  {report.strengths.map((s, i) => (
                                    <div key={i} className="flex gap-3 items-start bg-green-50/50 rounded-xl p-3">
                                      <div className="w-7 h-7 rounded-full text-white flex items-center justify-center flex-shrink-0 text-[11px] font-black" style={{ background: 'linear-gradient(135deg, #10B981, #059669)' }}>{i + 1}</div>
                                      <div className="text-[13px] text-green-900 leading-[1.8] flex-1 font-medium">{s}</div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                            {report.weaknesses && report.weaknesses.length > 0 && (
                              <div className="bg-white rounded-3xl p-7 shadow-sm border border-slate-100 relative overflow-hidden">
                                <div className="absolute top-0 left-0 w-full h-1" style={{ background: 'linear-gradient(90deg, #F59E0B, #FBBF24)' }} />
                                <div className="flex items-center gap-3 mb-5">
                                  <div className="w-12 h-12 rounded-2xl flex items-center justify-center text-[24px]" style={{ background: 'linear-gradient(135deg, #FEF3C7, #FDE68A)' }}>🎯</div>
                                  <div>
                                    <div className="text-[9px] font-bold text-amber-700 tracking-[3px] uppercase">Improvements</div>
                                    <div className="text-[18px] font-extrabold text-amber-800">개선 포인트</div>
                                  </div>
                                </div>
                                <div className="flex flex-col gap-3">
                                  {report.weaknesses.map((s, i) => (
                                    <div key={i} className="flex gap-3 items-start bg-amber-50/50 rounded-xl p-3">
                                      <div className="w-7 h-7 rounded-lg text-white flex items-center justify-center flex-shrink-0 text-[14px] font-black" style={{ background: 'linear-gradient(135deg, #F59E0B, #D97706)' }}>▸</div>
                                      <div className="text-[13px] text-amber-900 leading-[1.8] flex-1 font-medium">{s}</div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}
                          </div>

                          {report.university_fit && (
                            <div className="rounded-3xl p-8 mb-8 relative overflow-hidden" style={{ background: 'linear-gradient(135deg, #0F172A 0%, #1E293B 100%)', boxShadow: '0 20px 60px rgba(15, 23, 42, 0.3)' }}>
                              <div className="absolute top-0 right-0 w-64 h-64 rounded-full opacity-20" style={{ background: 'radial-gradient(circle, #DC2626 0%, transparent 70%)', transform: 'translate(30%, -30%)' }} />
                              <div className="relative z-10">
                                <div className="flex items-center gap-3 mb-5">
                                  <div className="text-4xl">🎓</div>
                                  <div>
                                    <div className="text-[9px] font-bold text-red-300 tracking-[3px] uppercase">Target University</div>
                                    <div className="text-[11px] font-bold text-slate-400">목표 대학 적합도</div>
                                  </div>
                                </div>
                                <div className="flex items-center justify-between gap-6 flex-wrap mb-6">
                                  <div>
                                    <div className="text-[28px] font-extrabold text-white mb-1" style={{ fontFamily: 'Georgia, serif' }}>{report.university_fit.university}</div>
                                    <div className="text-[16px] font-bold text-slate-300">{report.university_fit.department}</div>
                                  </div>
                                  <div className="text-right">
                                    <div className="text-[11px] font-bold text-red-300 tracking-[2px] uppercase mb-1">Fit Score</div>
                                    <div className="flex items-baseline gap-1 justify-end">
                                      <div className="text-[64px] font-black leading-none" style={{ color: '#F87171', fontFamily: 'Georgia, serif' }}>{report.university_fit.fit_score}</div>
                                      <div className="text-[24px] font-bold text-red-300">%</div>
                                    </div>
                                  </div>
                                </div>
                                <div className="h-4 bg-white/10 rounded-full overflow-hidden mb-4">
                                  <div className="h-full rounded-full" style={{ width: `${report.university_fit.fit_score}%`, background: 'linear-gradient(90deg, #F87171, #DC2626, #B91C1C)', boxShadow: '0 0 20px rgba(220, 38, 38, 0.5)' }} />
                                </div>
                                {report.university_fit.reason && (<div className="text-[13px] text-slate-300 leading-[1.8] bg-white/5 rounded-xl p-4 border border-white/10">💬 {report.university_fit.reason}</div>)}
                              </div>
                            </div>
                          )}

                          {report.season_guide && (
                            <div className="bg-white rounded-3xl p-8 mb-8 shadow-sm border border-slate-100 relative overflow-hidden">
                              <div className="absolute top-0 left-0 w-full h-1" style={{ background: 'linear-gradient(90deg, #10B981, #34D399, #6EE7B7)' }} />
                              <div className="flex items-center gap-3 mb-6">
                                <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-[28px]" style={{ background: 'linear-gradient(135deg, #D1FAE5, #A7F3D0)' }}>🌱</div>
                                <div>
                                  <div className="text-[9px] font-bold text-green-700 tracking-[3px] uppercase">Seasonal Guide</div>
                                  <div className="text-[22px] font-extrabold text-green-800">{report.season_guide.title}</div>
                                  <div className="text-[12px] font-semibold text-green-700 mt-0.5">{report.season_guide.subtitle}</div>
                                </div>
                              </div>
                              {Array.isArray(report.season_guide.content) && (
                                <div className="grid grid-cols-2 gap-3">
                                  {report.season_guide.content.map((c: string, i: number) => (
                                    <div key={i} className="flex gap-3 items-start rounded-2xl p-4 border border-green-100" style={{ background: 'linear-gradient(135deg, #ECFDF5, #F0FDF4)' }}>
                                      <div className="w-8 h-8 rounded-xl text-white flex items-center justify-center flex-shrink-0 text-[12px] font-black" style={{ background: 'linear-gradient(135deg, #10B981, #059669)' }}>{String(i + 1).padStart(2, '0')}</div>
                                      <div className="text-[13px] text-green-900 leading-[1.8] flex-1 font-medium">{c}</div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                          {report.saenggibu_direction && (
                            <div className="bg-white rounded-3xl p-8 mb-8 shadow-sm border border-slate-100 relative overflow-hidden">
                              <div className="absolute top-0 left-0 w-full h-1" style={{ background: 'linear-gradient(90deg, #7C3AED, #A78BFA, #C4B5FD)' }} />
                              <div className="flex items-center gap-3 mb-6">
                                <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-[28px]" style={{ background: 'linear-gradient(135deg, #F5F3FF, #EDE9FE)' }}>📚</div>
                                <div>
                                  <div className="text-[9px] font-bold text-purple-700 tracking-[3px] uppercase">Saenggibu Design</div>
                                  <div className="text-[22px] font-extrabold text-purple-800">생활기록부 방향성 제안</div>
                                  <div className="text-[12px] font-semibold text-purple-700 mt-0.5">전공 합격을 위한 핵심 설계</div>
                                </div>
                              </div>
                              <div className="grid grid-cols-2 gap-4">
                                {Object.entries(report.saenggibu_direction).map(([key, items]) => (
                                  <div key={key} className="rounded-2xl p-5 border border-purple-100" style={{ background: 'linear-gradient(135deg, #FAF5FF, #F5F3FF)' }}>
                                    <div className="flex items-center gap-2 mb-3">
                                      <div className="w-1 h-5 rounded-full" style={{ background: 'linear-gradient(180deg, #7C3AED, #A78BFA)' }} />
                                      <div className="text-[14px] font-extrabold text-purple-900">{key}</div>
                                    </div>
                                    {Array.isArray(items) && (
                                      <div className="flex flex-col gap-2">
                                        {items.map((item, i) => (
                                          <div key={i} className="flex gap-2 items-start">
                                            <div className="text-purple-500 flex-shrink-0 text-[12px] font-bold mt-1">◆</div>
                                            <div className="text-[12px] text-purple-900 leading-[1.7] flex-1">{item}</div>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}

                          {report.next_period_plan && (
                            <div className="rounded-3xl p-8 mb-8 relative overflow-hidden" style={{ background: 'linear-gradient(135deg, #FFF7ED 0%, #FFEDD5 50%, #FDBA74 100%)', boxShadow: '0 20px 60px rgba(251, 146, 60, 0.2)' }}>
                              <div className="absolute top-4 right-6 text-8xl opacity-15">🎯</div>
                              <div className="relative z-10">
                                <div className="flex items-center gap-3 mb-4">
                                  <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-[28px] bg-white shadow-md">🎯</div>
                                  <div>
                                    <div className="text-[9px] font-bold text-orange-800 tracking-[3px] uppercase">Next Period Plan</div>
                                    <div className="text-[22px] font-extrabold text-orange-900">다음 회차까지 준비할 것</div>
                                  </div>
                                </div>
                                <div className="text-[15px] leading-[2] text-orange-900 font-medium bg-white/40 rounded-2xl p-5 border border-orange-200" style={{ fontFamily: 'Georgia, serif' }}>{report.next_period_plan}</div>
                              </div>
                            </div>
                          )}

                          {selExam?.teacher_comment && (
                            <div className="rounded-3xl p-8 mb-8 relative overflow-hidden" style={{ background: `linear-gradient(135deg, #EFF6FF 0%, #DBEAFE 100%)`, borderLeft: `8px solid ${THEME.accent}`, boxShadow: `0 20px 60px ${THEME.accentShadow}` }}>
                              <div className="absolute top-6 right-8 text-8xl opacity-10" style={{ fontFamily: 'Georgia, serif' }}>"</div>
                              <div className="relative z-10">
                                <div className="flex items-center gap-3 mb-5">
                                  <div className="w-14 h-14 rounded-2xl flex items-center justify-center text-[28px] bg-white shadow-md">👨‍🏫</div>
                                  <div>
                                    <div className="text-[9px] font-bold tracking-[3px] uppercase" style={{ color: THEME.accentDark }}>Teacher's Note</div>
                                    <div className="text-[22px] font-extrabold" style={{ color: THEME.accentDark }}>선생님 특별 코멘트</div>
                                  </div>
                                </div>
                                <div className="text-[16px] leading-[2.2] font-medium italic" style={{ color: THEME.accentDark, fontFamily: 'Georgia, serif' }}>"{selExam.teacher_comment}"</div>
                              </div>
                            </div>
                          )}

                          {report.summary_for_parents && (
                            <div className="rounded-3xl p-10 mb-8 relative overflow-hidden" style={{ background: 'linear-gradient(135deg, #FEF3C7 0%, #FDE68A 50%, #FBBF24 100%)', boxShadow: '0 20px 60px rgba(251, 191, 36, 0.25)' }}>
                              <div className="absolute top-8 right-10 text-8xl opacity-15" style={{ fontFamily: 'Georgia, serif' }}>"</div>
                              <div className="absolute bottom-8 left-10 text-8xl opacity-15 rotate-180" style={{ fontFamily: 'Georgia, serif' }}>"</div>
                              <div className="relative z-10 max-w-2xl mx-auto">
                                <div className="flex items-center gap-3 mb-6 justify-center">
                                  <div className="w-12 h-0.5" style={{ background: '#92400E' }} />
                                  <div className="text-[10px] font-bold tracking-[4px]" style={{ color: '#92400E' }}>LETTER TO PARENTS</div>
                                  <div className="w-12 h-0.5" style={{ background: '#92400E' }} />
                                </div>
                                <div className="text-[24px] font-extrabold text-center mb-6" style={{ color: '#78350F', fontFamily: 'Georgia, serif' }}>학부모님께 드리는 메시지</div>
                                <div className="text-[15px] leading-[2.2] text-center font-medium" style={{ color: '#78350F', fontFamily: 'Georgia, serif' }}>{report.summary_for_parents}</div>
                                <div className="text-right mt-8 text-[12px] font-bold" style={{ color: '#92400E', fontFamily: 'Georgia, serif' }}>— {academyName} 입시 컨설팅 드림</div>
                              </div>
                            </div>
                          )}

                          <div className="bg-white rounded-3xl p-8 text-center shadow-sm border border-slate-100">
                            <div className="flex items-center justify-center gap-3 mb-4">
                              <div className="w-12 h-0.5" style={{ background: THEME.accent }} />
                              <div className="text-[24px] font-black tracking-[4px]" style={{ color: THEME.accent, fontFamily: 'Georgia, serif' }}>{academyName}</div>
                              <div className="w-12 h-0.5" style={{ background: THEME.accent }} />
                            </div>
                            <div className="text-[10px] text-slate-400 leading-[1.8] max-w-lg mx-auto">
                              본 리포트는 AI 분석과 담당 선생님의 전문 코멘트를 바탕으로 작성되었습니다.<br />
                              © 2026 {academyName}
                            </div>
                          </div>

                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </>
      )}

      {/* ═══════════════════════════════════════════════════════════ */}
      {/* 🆕 학과 선택 모달 */}
      {/* ═══════════════════════════════════════════════════════════ */}
      {showMajorPicker && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center px-4"
          style={{ background: 'rgba(15, 23, 42, 0.55)', backdropFilter: 'blur(4px)' }}
          onClick={() => !preparing && setShowMajorPicker(false)}
        >
          <div
            className="bg-white border border-line rounded-2xl shadow-[0_25px_80px_rgba(15,23,42,0.25)] w-full max-w-[600px] max-h-[85vh] flex flex-col overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            {/* 헤더 */}
            <div className="px-6 py-5 border-b border-line flex-shrink-0" style={{ background: THEME.accentBg }}>
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className="text-[10px] font-bold tracking-[3px] uppercase px-2.5 py-0.5 rounded-full"
                    style={{ color: THEME.accentDark, background: '#fff', border: `1px solid ${THEME.accentBorder}60` }}
                  >
                    Step 1
                  </span>
                  <div className="text-[16px] font-extrabold text-ink">학과 선택</div>
                </div>
                <button
                  onClick={() => !preparing && setShowMajorPicker(false)}
                  disabled={preparing}
                  className="text-ink-muted hover:text-ink text-xl font-bold disabled:opacity-30"
                >
                  ×
                </button>
              </div>
              <div className="text-[12px] text-ink-secondary leading-[1.6]">
                전공특화 문제는 <strong className="text-ink">{selExam?.grade}</strong> + 선택한 학과를 기반으로 출제됩니다.
              </div>
            </div>

            {/* 검색 */}
            <div className="px-6 pt-4 pb-3 flex-shrink-0">
              <div className="relative">
                <input
                  type="text"
                  value={majorSearch}
                  onChange={e => setMajorSearch(e.target.value)}
                  placeholder="학과명을 검색하세요 (예: 의예, 컴퓨터, 경영...)"
                  className="w-full px-4 py-3 pr-10 border border-line rounded-lg text-[13px] outline-none transition-all"
                  style={{
                    fontWeight: 500,
                  }}
                  onFocus={e => {
                    e.currentTarget.style.borderColor = THEME.accent
                    e.currentTarget.style.boxShadow = `0 0 0 3px ${THEME.accent}1a`
                  }}
                  onBlur={e => {
                    e.currentTarget.style.borderColor = '#E5E7EB'
                    e.currentTarget.style.boxShadow = 'none'
                  }}
                  autoFocus
                />
                <div className="absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted text-sm">
                  🔍
                </div>
              </div>
              <div className="mt-2 text-[11px] text-ink-muted">
                전체 <strong className="text-ink">{activeMajors.length}</strong>개 학과 중 <strong style={{ color: THEME.accent }}>{filteredMajors.length}</strong>개 표시
              </div>
            </div>

            {/* 학과 리스트 */}
            <div className="flex-1 overflow-y-auto px-6 pb-3">
              {filteredMajors.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-10 text-ink-muted gap-2">
                  <div className="text-4xl">🔎</div>
                  <div className="text-[13px] font-bold text-ink">검색 결과가 없어요</div>
                  <div className="text-[11px] text-ink-secondary">다른 키워드로 검색해보세요</div>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  {filteredMajors.map((m: any) => {
                    const isPicked = pickedMajorId === m.id
                    return (
                      <button
                        key={m.id}
                        onClick={() => {
                          setPickedMajorId(m.id)
                          setPickedMajorName(m.name)
                        }}
                        className="text-left rounded-lg px-3 py-2.5 transition-all flex items-center gap-2 text-[12px]"
                        style={{
                          border: `2px solid ${isPicked ? THEME.accent : '#E5E7EB'}`,
                          background: isPicked ? THEME.accentBg : '#fff',
                          fontWeight: isPicked ? 700 : 500,
                          color: isPicked ? THEME.accentDark : '#1F2937',
                          boxShadow: isPicked ? `0 4px 12px ${THEME.accentShadow}` : 'none',
                        }}
                      >
                        <div
                          className="w-4 h-4 rounded-full flex items-center justify-center flex-shrink-0 transition-all"
                          style={{
                            border: `2px solid ${isPicked ? THEME.accent : '#D1D5DB'}`,
                            background: isPicked ? THEME.accent : '#fff',
                          }}
                        >
                          {isPicked && (
                            <svg className="w-2.5 h-2.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={4}>
                              <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </div>
                        <span className="flex-1 leading-[1.4]">{m.name}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            {/* 푸터 */}
            <div className="px-6 py-4 border-t border-line flex items-center justify-between gap-3 flex-shrink-0 bg-white">
              <div className="text-[12px] text-ink-secondary leading-[1.5]">
                {pickedMajorName ? (
                  <>
                    선택: <strong className="text-ink" style={{ color: THEME.accentDark }}>🎓 {pickedMajorName}</strong>
                  </>
                ) : (
                  '학과를 선택해주세요'
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setShowMajorPicker(false)}
                  disabled={preparing}
                  className="px-4 py-2 text-[12px] font-semibold text-ink-secondary rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
                >
                  취소
                </button>
                <button
                  onClick={handleConfirmMajorAndStart}
                  disabled={!pickedMajorId || preparing || startExam.isPending}
                  className="px-5 py-2 text-white rounded-lg text-[13px] font-bold disabled:opacity-50 transition-all"
                  style={{ background: THEME.accent, boxShadow: `0 4px 12px ${THEME.accentShadow}` }}
                >
                  {preparing ? '⏳ 문제 준비 중...' : '🚀 시험 시작'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}