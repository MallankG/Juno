import { Mount, Subscription, UiSchema } from "@effect/ui"
import { Html } from "@effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { ACCESSORIES, browPaths, moodOf, mouthPath, type Shape, skinOf } from "../domain/Face.ts"

export interface FaceOptions {
  readonly uid: string
  readonly skin: string
  readonly mood: string
  readonly talking: boolean
  readonly accessory: string | null
  readonly gaze: readonly [number, number]
  readonly blinking: boolean
}

const num = (n: number) => String(Math.round(n * 100) / 100)

const ShapeArt = <M>(h: Html.H<M>, s: Shape) => {
  switch (s.t) {
    case "path":
      return h.path.class(s.flame === true && "flame").attrs({
        d: s.d,
        fill: s.fill ?? "none",
        stroke: s.stroke ?? "none",
        "stroke-width": num(s.sw ?? 0),
        "stroke-linecap": "round",
        transform: s.transform ?? "",
        opacity: num(s.opacity ?? 1)
      })
    case "ellipse":
      return h.ellipse.attrs({
        cx: num(s.cx), cy: num(s.cy), rx: num(s.rx), ry: num(s.ry), fill: s.fill,
        stroke: s.stroke ?? "none", "stroke-width": num(s.sw ?? 0), transform: s.transform ?? ""
      })
    case "circle":
      return h.circle.attrs({ cx: num(s.cx), cy: num(s.cy), r: num(s.r), fill: s.fill })
    case "rect":
      return h.rect.attrs({ x: num(s.x), y: num(s.y), width: num(s.w), height: num(s.h), rx: num(s.rx ?? 0), fill: s.fill })
  }
}

const INK = "#0A0A0A"

// A pill-shaped eye. Blinks and moods squash it with CSS classes.
const Eye = <M>(h: Html.H<M>, side: "l" | "r", cx: number, gaze: readonly [number, number], classes: ReadonlyArray<string | false>) =>
  h.g.class("eye", `eye-${side}`, ...classes).children(
    h.rect.attrs({ x: num(cx - 8 + gaze[0] * 1.6), y: num(92 + gaze[1] * 1.6), width: "16", height: "40", rx: "8", fill: INK })
  )

/** Draws Ember, Juno's face: a glowing disc whose feelings live in its eyes. */
export const FaceArt = <M>(h: Html.H<M>, o: FaceOptions) => {
  const m = moodOf(o.mood)
  const skin = skinOf(o.skin)
  const brows = browPaths(m)
  const mouth = mouthPath(m)
  const gaze = m.look ?? o.gaze
  const eyeClasses: ReadonlyArray<string | false> = [o.blinking && "shut", m.eyes === "soft" && "soft", m.eyes === "wide" && "wide", m.eyes === "drowsy" && "drowsy"]
  const accessory = o.accessory ? ACCESSORIES[o.accessory] : undefined
  // Ember is mostly eyes: a mouth only for a wide-open face or a frown.
  const showMouth = (mouth.filled && m.open >= 8) || m.smile < 0
  // Mouth shapes are drawn for a 17px-wide mouth at y 154; Ember's sits lower and a little larger.
  const mouthAt = "translate(120 170) scale(1.25) translate(-120 -154)"

  return h.svg
    .class("avatar-face", m.eyes === "happy" && "eyes-happy", m.eyes === "wink" && "eyes-wink", m.dots === true && "thinking", m.zzz === true && "sleepy", m.bounce === true && "bounce", o.talking && "talking")
    .attrs({ viewBox: "0 0 240 240", role: "img", "aria-label": `Juno, feeling ${o.mood}` })
    .children(
      h.g.class("bob").children(
        h.g.class("tilt").attrs({ transform: `rotate(${num(m.tilt)} 120 124)` }).children(
          h.circle.attrs({ cx: "120", cy: "124", r: "100", fill: skin.accent }),
          h.g.class("face").children(
            brows
              ? h.g.children(...brows.map((d) => h.path.class("brow").attrs({ d, stroke: INK, "stroke-width": "10", fill: "none", "stroke-linecap": "round" })))
              : false,
            Eye(h, "l", 92, gaze, eyeClasses),
            Eye(h, "r", 148, gaze, eyeClasses),
            h.path.class("happy-eye", "happy-l").attrs({ d: "M74 124 Q92 98 110 124", stroke: INK, "stroke-width": "13", fill: "none", "stroke-linecap": "round" }),
            h.path.class("happy-eye", "happy-r").attrs({ d: "M130 124 Q148 98 166 124", stroke: INK, "stroke-width": "13", fill: "none", "stroke-linecap": "round" }),
            o.talking
              ? h.g.class("talk").attrs({ transform: mouthAt }).children(
                ...[4, 10, 16].map((open, i) =>
                  h.path.class(`talk-${i + 1}`).attrs({ d: mouthPath(m, open).d, fill: INK, stroke: INK, "stroke-width": "6", "stroke-linejoin": "round" }))
              )
              : showMouth
              ? h.path.class("mouth").attrs({
                d: mouth.d,
                transform: mouthAt,
                fill: mouth.filled ? INK : "none",
                stroke: INK,
                "stroke-width": "7",
                "stroke-linecap": "round",
                "stroke-linejoin": "round"
              })
              : false
          ),
          // Festival hats were drawn for the old head; this maps them onto the disc.
          accessory
            ? h.g.attrs({ transform: "translate(-10 -16) scale(1.087)" }).children(
              h.g.class("accessory").attrs({ transform: accessory.transform ?? "" }).children(...accessory.shapes.map((s) => ShapeArt(h, s)))
            )
            : false
        ),
        h.g.class("dots").attrs({ fill: skin.accent }).children(
          h.circle.attrs({ cx: "204", cy: "40", r: "6" }),
          h.circle.attrs({ cx: "218", cy: "22", r: "8" }),
          h.circle.attrs({ cx: "232", cy: "2", r: "10" })
        ),
        h.g.class("zzz").children(
          h.svgText.attrs({ x: "198", y: "44" }).children("z"),
          h.svgText.attrs({ x: "214", y: "22" }).children("z")
        )
      )
    )
}

/** An uploaded photo in a circle. Its mood shows as a small Ember, since a photo can't change expression. */
export const PhotoArt = <M>(h: Html.H<M>, o: { readonly image: string; readonly mood: string; readonly talking: boolean; readonly name: string; readonly skin: string }) => {
  const m = moodOf(o.mood)
  return h.div
    .class("photo-avatar", m.dots === true && "thinking", m.bounce === true && "bounce", o.talking && "talking")
    .attrs({ role: "img", "aria-label": `${o.name}, feeling ${o.mood}` })
    .children(
      h.div.class("bob").children(
        h.img.attrs({ src: o.image, alt: "" }),
        h.span.class("mood-badge").attr("aria-hidden", "true").children(
          FaceArt(h, { uid: "badge", skin: o.skin, mood: o.mood, talking: false, accessory: null, gaze: [0, 0], blinking: false })
        ),
        h.span.class("photo-dots").attr("aria-hidden", "true").children(h.i(), h.i(), h.i())
      )
    )
}

// Where the pointer or finger is, relative to the face, for its eyes to follow.
const TrackPointer = Mount.makeStream(
  "TrackPointer",
  {},
  (node: Element) =>
    Stream.callback<{ readonly x: number; readonly y: number }>(
      (queue) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            const clamp = (n: number) => Math.round(Math.max(-5, Math.min(5, n)) * 2) / 2
            const onMove = (e: PointerEvent) => {
              const r = node.getBoundingClientRect()
              if (!r.width) return
              Queue.offerUnsafe(queue, {
                x: clamp(((e.clientX - (r.left + r.width / 2)) / r.width) * 10),
                y: clamp(((e.clientY - (r.top + r.height / 2)) / r.height) * 10)
              })
            }
            window.addEventListener("pointermove", onMove, { passive: true })
            return onMove
          }),
          (onMove) => Effect.sync(() => window.removeEventListener("pointermove", onMove))
        ),
      { bufferSize: 1, strategy: "sliding" }
    )
)

export const AvatarMessage = UiSchema.TaggedEnum({
  MovedPointer: { x: Schema.Number, y: Schema.Number },
  StartedBlink: {},
  EndedBlink: {}
})

// Blink every few seconds, at a random moment, like a person.
const blinks = Stream.forever(
  Stream.concat(
    Stream.fromEffect(Effect.suspend(() => Effect.sleep(2400 + Math.random() * 3800)).pipe(Effect.as(AvatarMessage.StartedBlink()))),
    Stream.fromEffect(Effect.sleep(130).pipe(Effect.as(AvatarMessage.EndedBlink())))
  )
)

/** Ember: an animated face whose mood, skin and accessory come from its parent. */
export const Avatar = Html.component({
  name: "Avatar",
  props: Schema.Struct({
    uid: Schema.String,
    skin: Schema.String,
    mood: Schema.String,
    talking: Schema.Boolean,
    accessory: Schema.NullOr(Schema.String),
    image: Schema.NullOr(Schema.String),
    name: Schema.String
  }),
  model: Schema.Struct({ gx: Schema.Number, gy: Schema.Number, blinking: Schema.Boolean }),
  message: AvatarMessage
}).make({
  init: () => ({ gx: 0, gy: 0, blinking: false }),
  update: {
    MovedPointer: ($, { x, y }) => ($.model.gx === x && $.model.gy === y ? $.model : $.evolve({ gx: x, gy: y })),
    StartedBlink: ($) => $.evolve({ blinking: true }),
    EndedBlink: ($) => $.evolve({ blinking: false })
  },
  subscriptions: () => [Subscription.make("blink", blinks)],
  view: (h, model) =>
    h.props.image
      ? PhotoArt(h, { image: h.props.image, mood: h.props.mood, talking: h.props.talking, name: h.props.name, skin: h.props.skin })
      : FaceArt(h, {
      uid: h.props.uid,
      skin: h.props.skin,
      mood: h.props.mood,
      talking: h.props.talking,
      accessory: h.props.accessory,
      gaze: [model.gx, model.gy],
      blinking: model.blinking
    }).onMount(TrackPointer().pipe(Mount.map(({ x, y }) => AvatarMessage.MovedPointer({ x, y }))))
})
