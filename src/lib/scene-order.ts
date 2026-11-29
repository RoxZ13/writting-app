import type { Scene } from '../db/db'

export type SceneOrderRule = NonNullable<Scene['orderRules']>[number]
export type SceneOrderConflict = { ownerId: string; anchorId: string; position: SceneOrderRule['position'] }

export function hasScenePlan(scene: Pick<Scene, 'title' | 'goal' | 'wordCount'>) {
  return Boolean(scene.title?.trim() && (scene.goal?.trim() || scene.wordCount > 0))
}

/** Only a new conflict can stop a move. Existing inconsistencies can always be repaired. */
export function introducedOrderConflict(scenes: Scene[], current: string[], proposed: string[]): SceneOrderConflict | undefined {
  const oldIndex = new Map(current.map((id, index) => [id, index]))
  const newIndex = new Map(proposed.map((id, index) => [id, index]))
  const relation = (index: Map<string, number>, ownerId: string, rule: SceneOrderRule) => {
    const owner = index.get(ownerId)
    const anchor = index.get(rule.sceneId)
    if (owner === undefined || anchor === undefined) return undefined
    return rule.position === 'after' ? owner > anchor : owner < anchor
  }
  for (const scene of scenes) {
    if (!scene.orderRules?.length || !hasScenePlan(scene)) continue
    for (const rule of scene.orderRules) {
      const before = relation(oldIndex, scene.id, rule)
      const after = relation(newIndex, scene.id, rule)
      if ((before !== false && after === false) || (before === true && after === undefined)) {
        return { ownerId: scene.id, anchorId: rule.sceneId, position: rule.position }
      }
    }
  }
}

export function createsOrderCycle(scenes: Scene[], ownerId: string, rule: SceneOrderRule) {
  const outgoing = new Map<string, string[]>()
  for (const scene of scenes) {
    for (const edge of scene.orderRules ?? []) {
      if (scene.id === ownerId && edge.sceneId === rule.sceneId) continue
      const [first, second] = edge.position === 'before' ? [scene.id, edge.sceneId] : [edge.sceneId, scene.id]
      const next = outgoing.get(first) ?? []
      next.push(second)
      outgoing.set(first, next)
    }
  }
  const [start, end] = rule.position === 'before' ? [ownerId, rule.sceneId] : [rule.sceneId, ownerId]
  const pending = [end]
  const seen = new Set<string>()
  for (const id of pending) {
    if (id === start) return true
    if (seen.has(id)) continue
    seen.add(id)
    pending.push(...(outgoing.get(id) ?? []))
  }
  return false
}
