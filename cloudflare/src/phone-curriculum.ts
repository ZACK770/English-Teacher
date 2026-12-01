import type { LearningTarget, LessonPlan } from "./learning";
import { coherentPrioritySlice } from "./success-scenes";

export const PHONE_TARGET_LOAD = { light: 6, normal: 8, intensive: 12 } as const;
export const PHONE_MAX_TARGETS = PHONE_TARGET_LOAD.intensive;
export type CurriculumHistory = {
  score?: number | null; independent_calls?: number; attempts?: number;
  exposures?: number; last_practiced?: string | null; last_exposed?: string | null;
  assigned?: number; last_assigned?: string | null;
};
export const independentKnowledge = (h?: CurriculumHistory) => Number(h?.score ?? -1) >= 80 && Number(h?.independent_calls ?? 0) >= 1;
export const masteredKnowledge = (h?: CurriculumHistory) => independentKnowledge(h) && Number(h?.independent_calls ?? 0) >= 2;
const HOUR = 3_600_000;
const seenAt = (h?: CurriculumHistory) => Math.max(0, ...[h?.last_assigned,h?.last_practiced,h?.last_exposed].map(s => s ? Date.parse(s) || 0 : 0));
const previouslyPracticed = (h?: CurriculumHistory) => Number(h?.attempts ?? 0) > 0 || Number(h?.exposures ?? 0) > 0;
const seen = (h?: CurriculumHistory) => Number(h?.assigned ?? 0) > 0 || previouslyPracticed(h);
export const reviewDue = (h: CurriculumHistory | undefined, now: number) => seen(h) && now - seenAt(h) >=
  (masteredKnowledge(h) ? 14 * 24 * HOUR : independentKnowledge(h) ? 24 * HOUR : previouslyPracticed(h) ? HOUR : 3 * 24 * HOUR);
const rank = { beginner: 0, intermediate: 1, fluent: 2 } as Record<string, number>;

/** Two distinct jobs: coverage (unseen before repeated) and spaced review. Assignment is
 * NOT evidence; a skipped word remains open. Strong independent evidence defers drilling,
 * but two independent calls are still required for mastery. No grade decay. */
export function selectPhoneCurriculum(pool: readonly LearningTarget[], history: ReadonlyMap<string, CurriculumHistory>, count: number, level: LessonPlan["level"], now = Date.now()) {
  const unique = [...new Map(pool.map(t => [t.id, t])).values()];
  const distance = (t: LearningTarget) => t.level in rank ? Math.abs(rank[t.level] - rank[level]) : 0;
  const candidates = unique.map((target,index) => {
    const h = history.get(target.id);
    // Prefer fresh coverage; unresolved but previously assigned targets rotate, rather than
    // blocking the entire queue. Initial independent evidence is not a cue to teach again.
    const tier = masteredKnowledge(h) ? 3 : independentKnowledge(h) ? 2 : seen(h) ? 1 : 0;
    return { target, index, distance: distance(target), score: tier, h };
  });
  const due = candidates.filter(c => reviewDue(c.h, now))
    .sort((a,b) => seenAt(a.h)-seenAt(b.h) || a.index-b.index);
  const budget = Math.min(3, Math.floor(count/3));
  // Keep separate recall opportunities for weak words and independently demonstrated
  // but not yet mastered words. One queue must not starve the other indefinitely.
  const reviews: typeof candidates = [];
  if (budget) {
    const weak = due.find(c=>c.score===1);
    const confirm = due.find(c=>c.score===2);
    if (weak) reviews.push(weak);
    if (confirm && reviews.length<budget) reviews.push(confirm);
    for (const c of due) {
      if (reviews.length>=budget) break;
      if (!reviews.includes(c)) reviews.push(c);
    }
  }
  const reserved = new Set(reviews.map(r => r.target.id));
  const open = candidates.filter(c => !reserved.has(c.target.id) && c.score < 2).sort((a,b) =>
    a.score-b.score || a.distance-b.distance || seenAt(a.h)-seenAt(b.h) || a.index-b.index);
  const focus = coherentPrioritySlice(open, Math.max(0,count-reviews.length));
  const selected = new Set([...focus,...reviews].map(r => r.target.id));
  // In a small/finished list, revisit only due known words. Do not fill with mastered
  // words prematurely; ordinary conversation can continue without a forced drill.
  const remaining = candidates.filter(c => !selected.has(c.target.id) && reviewDue(c.h, now))
    .sort((a,b) => a.score-b.score || seenAt(a.h)-seenAt(b.h) || a.index-b.index)
    .slice(0,Math.max(0,count-focus.length-reviews.length));
  return {
    vocabulary: [...focus,...reviews,...remaining].map(r => r.target),
    review_vocabulary_ids: [...reviews,...remaining].filter(r=>previouslyPracticed(r.h)).map(r=>r.target.id),
  };
}
