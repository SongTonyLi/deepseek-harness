/**
 * The main screen this application renders through, and the repaint rule the
 * renderer imposes on everything drawn above the terminal's viewport.
 *
 * pi-tui's `TuiMainScreen` draws into the terminal's own scrollback. It
 * repaints differentially only the lines whose index is at or after
 * `previousViewportTop`, the top of the last written frame's viewport, and
 * falls back to a full redraw that writes `ESC[2J ESC[H ESC[3J` - which
 * discards the terminal's scrollback - as soon as a line above it changed.
 * `previousViewportTop` is a high-water mark: every frame raises it towards
 * `frameLines - terminal.rows` and a shorter frame never lowers it again, so a
 * line that once left the window stays out of reach until the renderer redraws
 * in full and resets it.
 *
 * Anything that redraws lines a component already produced - the streaming
 * fade, a card fade, the focus gutter - therefore asks {@link repaintFloor} how
 * far into a block the renderer can still follow it, and
 * {@link GuardedMainScreen} gives the application the one moment where that
 * question can be answered: after a frame was built and before it is written.
 *
 * {@link GuardedMainScreen.suspend} is the other half of that rule: a
 * full-screen surface that takes the terminal holds the main screen off it
 * entirely rather than drawing over the conversation, so no line of the
 * conversation is rewritten while the surface is up and none of the surface's
 * own rows can reach the terminal's scrollback.
 *
 * The screen also keeps {@link PAGE_MARGIN_COLUMNS} blank columns on each
 * side of every frame: the tree lays out in the columns that remain and each
 * drawn line is moved right by that many spaces, so nothing the conversation
 * or the docked chrome draws touches either edge of the terminal.
 *
 * Every frame leaves here without its key marks: the screen takes them out
 * of the finished frame, overlays composited, and keeps where each marked
 * key was drawn ({@link GuardedMainScreen.keyFrame}).
 *
 * After {@link GuardedMainScreen.holdScrollbackColors}, a recolored line
 * above the window is written as the terminal already holds it, so a theme
 * change repaints the window and keeps the scrollback.
 * @module @deepseek-ai/dsh-tui-app/screen
 */

import { stripTerminalSequences, TuiMainScreen, type Terminal } from '@earendil-works/pi-tui'
import { EMPTY_KEY_FRAME, takeKeyFrame, type KeyFrame } from './key-chips.ts'

/**
 * How many times one frame is offered to the guard before it is written. Two
 * passes let the guard answer for the geometry its own first pass produced -
 * a gutter rewraps the block it marks - and end on a frame the application's
 * own record of what is marked describes.
 */
const SETTLE_PASSES = 2

/**
 * Blank columns held on each side of the conversation, the docked chrome, and
 * the editor. The terminal's own edges are the only thing they take, so every
 * surface of the main screen reads clear of them.
 */
export const PAGE_MARGIN_COLUMNS = 1

/** Below this width the padded editor can recurse while wrapping a single wide grapheme. */
const MIN_CONTENT_COLUMNS = 8

/** One cell asking the user to widen the terminal, common to both screens. */
export const RESIZE_MARK = '↔'

/**
 * The columns the tree lays out in at a terminal width, which is what every
 * surface drawn into the main screen is measured against. A terminal too
 * narrow to hold {@link MIN_CONTENT_COLUMNS} beside the margins gives up the
 * margins rather than the text, and the frame then fills its width, because a
 * line wider than the terminal is a frame pi-tui refuses.
 * @param width - the terminal's total width.
 * @returns the width inside the page margins, or the whole width on a terminal
 * too narrow for them.
 */
export function pageContentWidth(width: number): number {
  const inside = width - PAGE_MARGIN_COLUMNS * 2
  return inside < MIN_CONTENT_COLUMNS ? Math.max(1, width) : inside
}

/** The left margin as the spaces each drawn line is moved right by. */
const LEFT_MARGIN = ' '.repeat(PAGE_MARGIN_COLUMNS)

/**
 * The left page margin at a terminal width: what every drawn line, and
 * anything floated over one, is moved right by to line up with the columns
 * the tree lays out in.
 * @param width - the terminal's total width.
 * @returns the margin's spaces; empty on a terminal too narrow for the
 * margins, as {@link pageContentWidth} decides.
 */
export function pageMargin(width: number): string {
  return pageContentWidth(width) === width ? '' : LEFT_MARGIN
}

/**
 * Move every drawn line right by the left margin. A line with nothing on it
 * keeps its own emptiness rather than gaining trailing spaces, so a frame adds
 * no whitespace to what the terminal's scrollback holds.
 * @param lines - the frame the tree built inside the margins.
 * @param margin - the spaces to move each line by; empty on a terminal that
 * gave its margins up.
 * @returns the frame as it is written.
 */
function indentFrame(lines: readonly string[], margin: string): string[] {
  if (margin === '') return [...lines]
  return lines.map(line => line === '' ? line : `${margin}${line}`)
}

/**
 * The first line of one block the renderer can still repaint.
 * @param start - index of the block's first line in the frame.
 * @param viewportTop - the frame's first repaintable line, as
 * {@link GuardedMainScreen} hands it to its guard.
 * @returns the block's own first repaintable line index, 0 while the whole
 * block lies inside the window.
 */
export function repaintFloor(start: number, viewportTop: number): number {
  return Math.max(0, viewportTop - start)
}

/** The keys the last written frame drew, as a click is placed against them. */
export interface MainKeyFrame {
  /** The keys by frame line. */
  readonly keys: KeyFrame
  /** The frame line the renderer left the terminal's cursor on. */
  readonly cursorLine: number
}

/**
 * The main screen that settles each frame between building it and writing it.
 *
 * The guard is handed the frame's first repaintable line: the higher of the
 * renderer's own `previousViewportTop` and the boundary the frame just built
 * imposes once it is written. The first term is what the renderer judges this
 * write against. The second keeps every decision one frame ahead of that
 * judgement, so what the guard changes today it can still change back
 * tomorrow. Settling before the write also means a fade reaches the terminal
 * already settled instead of changing in the next frame, by which time its
 * lines may sit above the window.
 *
 * A frame the renderer writes in full instead - after a resize, or for a
 * change above its window - leaves the window at that frame's own viewport.
 * When the guard settled that frame against a higher `previousViewportTop`,
 * what it decided no longer matches the terminal, so the screen renders once
 * more and the guard settles against the window the terminal now has.
 *
 * It can also be suspended, which stops every write to the terminal while
 * leaving the renderer's record of the main screen exactly as it was. The
 * terminal restores that same screen when the surface that took it gives it
 * back, so the first frame after {@link GuardedMainScreen.resume} writes only
 * what changed meanwhile.
 */
export class GuardedMainScreen extends TuiMainScreen {
  /** What draws instead while another surface holds the terminal; absent while this screen does. */
  private onSuspendedRender: (() => void) | undefined
  /** The keys the last frame drew, by frame line. */
  private keys: KeyFrame = EMPTY_KEY_FRAME
  /**
   * Whether the guard settled the last frame against a `previousViewportTop`
   * above that frame's own viewport, which a frame written in full lowers.
   */
  private settledAboveViewport = false
  /** Whether lines above the window keep the colors the terminal holds; see {@link GuardedMainScreen.holdScrollbackColors}. */
  private holdingColors = false
  /** The lines the terminal holds, read while holding colors. */
  private heldLines: readonly string[] = []
  /** The top of the window those lines were written with. */
  private heldTop = 0
  /**
   * @param terminal - the terminal the tree renders into.
   * @param showHardwareCursor - whether the terminal's own cursor is the caret.
   * @param guard - given the frame's first repaintable line, the width it was
   * built at, and how many lines it has, applies what that geometry decides
   * and reports whether it changed any line; run at most
   * {@link SETTLE_PASSES} times per frame, each `true` on a frame that is
   * built again. The frame's own length is what places an overlay, which
   * pi-tui composites into its last `terminal.rows` lines.
   */
  constructor(
    terminal: Terminal,
    showHardwareCursor: boolean,
    private readonly guard: (viewportTop: number, width: number, frameLines: number) => boolean,
  ) {
    super(terminal, showHardwareCursor)
  }

  /** Whether the terminal can show only the resize marker, not interactive controls. */
  get tooNarrow(): boolean {
    return this.terminal.columns < MIN_CONTENT_COLUMNS
  }

  /**
   * Stop writing to the terminal, and answer every render request with
   * `onRender` instead.
   *
   * Nothing about the renderer's record of the main screen changes, so the
   * frame it will judge its next write against stays the frame the terminal
   * still holds behind the surface that took over.
   * @param onRender - called wherever a frame would have been written, so the
   * surface that owns the terminal draws on the application's existing render
   * requests rather than on a clock of its own.
   */
  suspend(onRender: () => void): void {
    this.onSuspendedRender = onRender
  }

  /** Write to the terminal again, and draw whatever changed while suspended. */
  resume(): void {
    if (this.onSuspendedRender === undefined) return
    this.onSuspendedRender = undefined
    this.requestRender()
  }

  /**
   * Request a frame, or draw the surface that suspended this screen.
   * @param force - redraw from scratch; ignored while suspended, where
   * discarding the record would lose the screen the terminal is holding.
   */
  override requestRender(force = false): void {
    const suspended = this.onSuspendedRender
    if (suspended === undefined) {
      super.requestRender(force)
      return
    }
    suspended()
  }

  /**
   * Write a frame now, or draw the suspending surface now.
   * @param force - redraw from scratch; ignored while suspended, as in
   * {@link GuardedMainScreen.requestRender}.
   */
  override renderNow(force = false): void {
    const suspended = this.onSuspendedRender
    if (suspended === undefined) {
      super.renderNow(force)
      return
    }
    suspended()
  }

  /**
   * Where the last written frame drew its keys, and the frame line the
   * terminal's cursor was left on, which is what a cursor report places the
   * frame by.
   * @returns the snapshot; later frames never change it.
   */
  keyFrame(): MainKeyFrame {
    return { keys: this.keys, cursorLine: this.captureRenderState().hardwareCursorRow }
  }

  /**
   * Take every key mark out of the finished frame before pi-tui resets and
   * writes its lines, keeping where each key was drawn. The renderer calls
   * this once per frame, after the overlays are composited into it and before
   * it is compared with what the terminal holds, so the kept cells are the
   * written frame's own.
   * @param lines - the finished frame.
   * @returns the frame with pi-tui's line resets applied and no key mark left.
   */
  protected override applyLineResets(lines: string[]): string[] {
    const marked = takeKeyFrame(lines)
    this.keys = marked.keys
    const reset = super.applyLineResets(marked.lines)
    return this.holdingColors ? this.keepHeldColors(reset) : reset
  }

  /**
   * From now on, write a line above the window that differs from the line the
   * terminal holds only in its escape sequences as the held line. The renderer
   * cannot repaint above the window without discarding the scrollback, so a
   * palette change leaves those lines in the colors they were written in and
   * recolors everything the window shows. Text changes above the window still
   * reach the renderer unchanged.
   */
  holdScrollbackColors(): void {
    this.holdingColors = true
  }

  /**
   * Replace each recolored line above the window with the line the terminal holds.
   * @param lines - the finished frame, line resets applied.
   * @returns the frame, with color-only changes above the window undone.
   */
  private keepHeldColors(lines: string[]): string[] {
    const held = this.heldLines
    const top = Math.min(this.heldTop, held.length, lines.length)
    for (let index = 0; index < top; index += 1) {
      // Both frames are dense and top bounds the loop by their lengths.
      const before = held[index] as string
      const line = lines[index] as string
      if (line !== before && stripTerminalSequences(line) === stripTerminalSequences(before)) lines[index] = before
    }
    return lines
  }

  /**
   * Write the frame, unless another surface holds the terminal, and request
   * one more frame when this one was written in full after the guard settled
   * it against a window top the full write lowered.
   */
  protected override doRender(): void {
    // A frame the renderer scheduled before the surface took the terminal
    // reaches here after it; writing it would draw the conversation over the
    // surface.
    if (this.onSuspendedRender !== undefined) return
    const fullRedraws = this.fullRedraws
    super.doRender()
    if (this.fullRedraws !== fullRedraws && this.settledAboveViewport) this.requestRender()
  }

  /**
   * Build the frame inside the page margins, let the guard settle what its
   * geometry decides, and build it again for every pass that changed a line.
   *
   * The guard is handed the width the tree was laid out in, not the terminal's
   * own, so the line counts it walks are the ones this frame has.
   * @param width - the terminal's total width.
   * @returns the frame to write, indented by the left margin and settled
   * against its own geometry.
   */
  override render(width: number): string[] {
    if (width < MIN_CONTENT_COLUMNS) return [RESIZE_MARK]
    const content = pageContentWidth(width)
    const margin = pageMargin(width)
    // The renderer moves `previousViewportTop` only while it writes a frame, so
    // one reading holds for every pass over this one. The same reading is what
    // a held color is judged against, so no frame copies the lines twice.
    const state = this.captureRenderState()
    const previousTop = state.previousViewportTop
    if (this.holdingColors) {
      this.heldLines = state.previousLines
      this.heldTop = previousTop
    }
    let lines = indentFrame(super.render(content), margin)
    for (let pass = 0; pass < SETTLE_PASSES; pass += 1) {
      if (!this.guard(Math.max(previousTop, lines.length - this.terminal.rows), content, lines.length)) break
      lines = indentFrame(super.render(content), margin)
    }
    this.settledAboveViewport = previousTop > Math.max(0, lines.length - this.terminal.rows)
    return lines
  }
}
