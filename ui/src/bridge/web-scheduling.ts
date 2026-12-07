/** Browser group progress and the queue/statistics policy in service/scheduling.rs. */
import type { Card, DueQueue, GroupProgress, QueueFilter, Stats, Timestamp } from '../types/srs';
import { DAY, studyDay } from './fsrs';
import type { PassFlag, WebState } from './web-storage';

export const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const passKey = (courseId: string, moduleId: string, sentenceId: string) => JSON.stringify([courseId, moduleId, sentenceId]);

export function passIndex(state: WebState): Map<string, PassFlag> {
  return new Map(state.passes.map((flag) => [passKey(flag.courseId, flag.moduleId, flag.sentenceId), flag]));
}

export function isPassed(index: Map<string, PassFlag>, courseId: string, moduleId: string, sentenceId: string): boolean {
  return (index.get(passKey(courseId, moduleId, sentenceId)) ?? index.get(passKey(courseId, '', sentenceId)))?.passed ?? false;
}

export function setPass(index: Map<string, PassFlag>, flag: PassFlag): void {
  index.set(passKey(flag.courseId, flag.moduleId, flag.sentenceId), flag);
}

export function groupProgress(card: Card, index: Map<string, PassFlag>): GroupProgress {
  const { courseId, moduleId, sentenceIds } = card;
  const remainingIds = sentenceIds.filter((id) => !isPassed(index, courseId, moduleId, id));
  const total = sentenceIds.length;
  return { total, remainingIds, passedCount: total - remainingIds.length, allPassed: total > 0 && !remainingIds.length };
}

export function refreshGroup(card: Card, index: Map<string, PassFlag>): void {
  if (card.cardType !== 'group') return;
  const { allPassed } = groupProgress(card, index);
  if (allPassed && card.status !== 'graduated') {
    card.resumeStatus = card.status;
    card.status = 'graduated';
  } else if (!allPassed && card.status === 'graduated') {
    if (card.resumeStatus === null) throw new Error('Group has no resume state');
    if (card.resumeStatus === 'relearning') card.stepMode = 'relearning';
    card.status = card.resumeStatus === 'review' ? 'review' : 'learning';
    card.resumeStatus = null;
  }
}

export function refreshModuleGroups(state: WebState, courseId: string, moduleId: string, index: Map<string, PassFlag>): void {
  for (const card of state.cards) {
    if (card.courseId !== courseId || card.moduleId !== moduleId || card.cardType !== 'group') continue;
    const previous = card.status;
    refreshGroup(card, index);
    if (previous !== card.status) card.revision++;
  }
}

function siblingKey(card: Card): string | null {
  return card.siblingGroupId === null ? null : JSON.stringify([card.courseId, card.moduleId, card.siblingGroupId]);
}

function logCounts(state: WebState, now: Timestamp) {
  const rolloverHour = state.params.rolloverHour;
  const today = studyDay(now, rolloverHour);
  const daily = new Map<number, number>();
  const siblings = new Map<string, string>();
  const cardsById = new Map(state.cards.map((card) => [card.cardId, card]));
  let todayNew = 0;
  let todayReviewCards = 0;
  const ordered = [...state.reviews].sort((a, b) => a.reviewedAt - b.reviewedAt || compareText(a.eventId, b.eventId));
  for (const entry of ordered) {
    if (entry.reviewedAt > now) break;
    const card = cardsById.get(entry.cardId);
    if (!card) continue;
    const day = studyDay(entry.reviewedAt, rolloverHour);
    daily.set(day, (daily.get(day) ?? 0) + 1);
    if (day !== today) continue;
    if (entry.isNew) todayNew++;
    if (entry.stateBefore === 'review') todayReviewCards++;
    const key = siblingKey(card);
    if (key !== null) siblings.set(key, card.cardId);
  }
  return { today, daily, siblings, todayNew, todayReviewCards };
}

const priority = (card: Card) => card.lastReviewAt === null ? 2 : card.status === 'review' ? 1 : 0;

export function dueQueue(
  state: WebState, filter: QueueFilter, now: Timestamp, installed: Set<string>,
): DueQueue {
  const log = logCounts(state, now);
  let newLeft = Math.max(0, state.params.dailyNewLimit - log.todayNew);
  let reviewLeft = Math.max(0, state.params.dailyReviewLimit - log.todayReviewCards);
  const items = filter.notebookId == null ? null : new Set(
    state.notebookItems.filter((item) => item.notebookId === filter.notebookId).map((item) => item.cardId),
  );
  const eligible = state.cards.filter((card) => installed.has(card.courseId) && card.status !== 'graduated'
    && (card.dueAt === null || card.dueAt <= now)
    && (filter.courseId == null || card.courseId === filter.courseId)
    && (filter.cardType == null || card.cardType === filter.cardType)
    && (items === null || items.has(card.cardId)));
  eligible.sort((a, b) => priority(a) - priority(b)
    || (a.dueAt ?? -Infinity) - (b.dueAt ?? -Infinity)
    || compareText(a.cardId, b.cardId));
  const queue: DueQueue = { cards: [], dueCount: 0, newCount: 0, learningCount: 0, reviewCount: 0 };
  for (const card of eligible) {
    const isNew = card.lastReviewAt === null;
    const isReview = card.status === 'review';
    if ((isNew && !newLeft) || (isReview && !reviewLeft)) continue;
    const key = siblingKey(card);
    if (key !== null) {
      const active = log.siblings.get(key);
      if (active !== undefined && active !== card.cardId) continue;
      log.siblings.set(key, card.cardId);
    }
    if (isNew) {
      newLeft--;
      queue.newCount++;
    } else if (isReview) {
      reviewLeft--;
      queue.reviewCount++;
    } else {
      queue.learningCount++;
    }
    queue.cards.push(card);
  }
  queue.dueCount = queue.cards.length;
  return queue;
}

function passedCount(state: WebState): number {
  const index = passIndex(state);
  const explicit = new Set(state.passes.filter((flag) => flag.moduleId !== '')
    .map((flag) => passKey(flag.courseId, '', flag.sentenceId)));
  const inherited = new Set<string>();
  for (const card of state.cards) {
    if (card.cardType !== 'group') continue;
    for (const id of card.sentenceIds) {
      if (!index.has(passKey(card.courseId, card.moduleId, id))) inherited.add(passKey(card.courseId, '', id));
    }
  }
  return state.passes.filter((flag) => {
    const key = passKey(flag.courseId, '', flag.sentenceId);
    return flag.passed && (flag.moduleId !== '' || !explicit.has(key) || inherited.has(key));
  }).length;
}

export function studyStats(state: WebState, now: Timestamp): Stats {
  const { today, daily, todayNew, todayReviewCards } = logCounts(state, now);
  let streak = 0;
  for (let day = daily.has(today) ? today : today - 1; daily.has(day); day--) streak++;
  const dailyReviews = Array.from({ length: 14 }, (_, index) => {
    const day = today - 13 + index;
    return { date: new Date(day * DAY).toISOString().split('T')[0]!, count: daily.get(day) ?? 0 };
  });
  return {
    todayReviewed: daily.get(today) ?? 0, todayNew, todayReviewCards, passedCount: passedCount(state), streak, dailyReviews,
  };
}
