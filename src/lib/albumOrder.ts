/**
 * Moves one song within an album's song list. On multi-disc albums the moved song joins the disc
 * it lands in: between two songs of the same disc, or next to the first/last song. Dropped exactly
 * on a disc boundary it keeps its own disc.
 */
export function moveAlbumSong<T extends { discNo: number | null }>(
  list: T[],
  from: number,
  to: number,
): T[] {
  const next = list.slice();
  const [moved] = next.splice(from, 1);
  if (!moved) return list;
  const multiDisc = new Set(list.map((t) => t.discNo ?? 1)).size > 1;
  let discNo = moved.discNo;
  if (multiDisc) {
    const above = next[to - 1];
    const below = next[to];
    if (above && below) discNo = above.discNo === below.discNo ? above.discNo : moved.discNo;
    else discNo = (above ?? below)?.discNo ?? moved.discNo;
  }
  next.splice(to, 0, { ...moved, discNo });
  return next;
}
