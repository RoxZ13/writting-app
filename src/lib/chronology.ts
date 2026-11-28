import type { Scene } from '../db/db'

export type EventPlacement =
  | { position: 'first' | 'unset' }
  | { position: 'before' | 'after' | 'together'; anchorId: string }

export function eventMomentOf(scene: Scene): Scene['eventMoment'] {
  const moment = scene.eventMoment
  return moment && typeof moment.id === 'string' && moment.id && Number.isFinite(moment.order) ? moment : undefined
}

/** Moment identity is independent of rank, so two offline inserts at the same rank stay distinct. */
export function chronologyOf(scenes: readonly Scene[]) {
  const moments = new Map<string, NonNullable<Scene['eventMoment']> & { scenes: Scene[] }>()
  const unplaced: Scene[] = []
  for (const scene of scenes) {
    const moment = eventMomentOf(scene)
    if (!moment) {
      unplaced.push(scene)
      continue
    }
    const group = moments.get(moment.id)
    if (group) {
      group.order = Math.min(group.order, moment.order)
      group.label ||= moment.label
      group.scenes.push(scene)
    } else {
      moments.set(moment.id, { ...moment, scenes: [scene] })
    }
  }
  return {
    moments: [...moments.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
    unplaced,
  }
}

export function momentLabel(moment: { label?: string }, index: number): string {
  return moment.label || `Момент ${index + 1}`
}

/** Use a new rank without changing other moments when the gap has space. */
export function betweenMoments(before: number | undefined, after: number | undefined): number | undefined {
  const rank = before === undefined ? (after ?? 1) - 1
    : after === undefined ? before + 1
    : before / 2 + after / 2
  return Number.isFinite(rank) && (before === undefined || rank > before) && (after === undefined || rank < after)
    ? rank
    : undefined
}
