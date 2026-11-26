// Expand (Tom, 2026-11-26: the free one for now, better quality later): Crop → Expand fills the part of the slide the
// photo doesn't cover with new picture, made up from the photo's edges. The AI fill the Remove brush uses (LaMa,
// js/lama-worker.js, in this browser: nothing sent anywhere, no cost) at its 512 x 512, so best for sky, walls, floors,
// grass; busy edges come out soft. The result is a new, bigger photo (the original's pixels kept exactly, the new parts
// round them) put in the layer's place, sized and placed so nothing on the slide moves; the original stays in the media
// store, so undo brings it back. Touch-ups and perspective are baked in; masks and the cut-out are carried across.
import { state } from './state.js';
import { getPicture, loadPicture } from './media.js';
import { dbPut } from './store.js';
import { newId } from './project.js';
import { photoSize, turn } from './render.js';
import { keystoned } from './looks.js';
import { photoNow, aiFill } from './ui/brush.js';

const SIDE = 512;     // (the AI fill's size)
const MOST = 4096;    // (the longest side of the expanded photo)
const PAINTED = ["brush", "subject", "lasso", "wand"];

export const expandStatus = { busy: false };

// The photo's own pixels at the frame's four corners → the box (photo pixels) the expanded photo must cover
function needed(crop, iw, ih, W, H) {
  const { dw, dh } = photoSize(crop, iw, ih, W, H), sx = dw / iw, sy = dh / ih;
  const cx = W / 2 + crop.x * W, cy = H / 2 + crop.y * H;
  let x0 = 0, y0 = 0, x1 = iw, y1 = ih;
  for (const [X, Y] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const [rx, ry] = turn(X - cx, Y - cy, -(crop.rotation || 0));
    const u = rx / sx + iw / 2, v = ry / sy + ih / 2;
    x0 = Math.min(x0, u); y0 = Math.min(y0, v); x1 = Math.max(x1, u); y1 = Math.max(y1, v);
  }
  return { x0: Math.floor(x0), y0: Math.floor(y0), x1: Math.ceil(x1), y1: Math.ceil(y1), sx, sy, cx, cy };
}

// Does the photo leave part of its frame uncovered? (Expand has something to do)
export function canExpand(layer, W, H) {
  const pic = layer && getPicture(layer.mediaId);
  if (!pic || pic.kind === "video") return false;
  const n = needed({ ...layer.crop, trim: undefined }, pic.width, pic.height, W, H);
  const edge = 0.005 * Math.max(pic.width, pic.height);
  return n.x0 < -edge || n.y0 < -edge || n.x1 > pic.width + edge || n.y1 > pic.height + edge;
}

// Expand `layer` to fill a frame W x H. Resolves true when it changed (the caller commits), false when nothing to do.
export async function expandPhoto(layer, W, H) {
  const pic = getPicture(layer.mediaId) || await loadPicture(layer.mediaId);
  if (!pic || pic.kind === "video") return false;
  const crop = layer.crop, iw = pic.width, ih = pic.height;
  delete crop.trim;
  if (!canExpand(layer, W, H)) return false;
  const n = needed(crop, iw, ih, W, H);
  const bw = n.x1 - n.x0, bh = n.y1 - n.y0, k = Math.min(1, MOST / Math.max(bw, bh));
  const NW = Math.round(bw * k), NH = Math.round(bh * k);
  const px = (0 - n.x0) * k, py = (0 - n.y0) * k, pw = iw * k, ph = ih * k; // (where the photo sits in it)

  // The photo as it shows now: touch-ups and perspective in
  let source = photoNow(layer, pic, 0, 0, iw, ih);
  source = keystoned(layer, source) || source;

  // The AI fill: the whole expanded picture fitted into 512 x 512; everything but the photo (and a sliver of its edge,
  // so the seam is remade too) is the part to fill
  const f = Math.min(SIDE / NW, SIDE / NH), fw = Math.round(NW * f), fh = Math.round(NH * f);
  const work = document.createElement("canvas");
  work.width = SIDE; work.height = SIDE;
  const wctx = work.getContext("2d", { willReadFrequently: true });
  wctx.fillStyle = "#808080";
  wctx.fillRect(0, 0, SIDE, SIDE);
  wctx.imageSmoothingQuality = "high";
  wctx.drawImage(source, px * f, py * f, pw * f, ph * f);
  const hole = new Uint8Array(SIDE * SIDE);
  const inset = 3, hx0 = px * f + inset, hy0 = py * f + inset, hx1 = (px + pw) * f - inset, hy1 = (py + ph) * f - inset;
  for (let y = 0; y < SIDE; y++) for (let x = 0; x < SIDE; x++) {
    const inside = x + 0.5 >= hx0 && x + 0.5 <= hx1 && y + 0.5 >= hy0 && y + 0.5 <= hy1;
    hole[y * SIDE + x] = inside ? 0 : 1;
  }
  const out = await aiFill(wctx.getImageData(0, 0, SIDE, SIDE).data, hole);
  wctx.putImageData(new ImageData(out, SIDE, SIDE), 0, 0);

  // Full size: the fill scaled up, the photo laid back over it exactly, its edge blended over a few pixels
  const big = document.createElement("canvas");
  big.width = NW; big.height = NH;
  const g = big.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.drawImage(work, 0, 0, fw, fh, 0, 0, NW, NH);
  const soft = Math.max(2, Math.round(0.006 * Math.max(NW, NH)));
  const photo = document.createElement("canvas");
  photo.width = NW; photo.height = NH;
  const p = photo.getContext("2d");
  p.imageSmoothingQuality = "high";
  p.drawImage(source, px, py, pw, ph);
  p.globalCompositeOperation = "destination-in";
  p.filter = `blur(${soft / 2}px)`;
  p.fillStyle = "#000";
  // (the photo's edges that meet the slide's own edge stay hard: only the new seams are blended)
  const l = n.x0 < 0 ? px + soft : 0, t = n.y0 < 0 ? py + soft : 0;
  const r = n.x1 > iw ? px + pw - soft : NW, b = n.y1 > ih ? py + ph - soft : NH;
  p.fillRect(l, t, r - l, b - t);
  p.filter = "none";
  g.drawImage(photo, 0, 0);

  // Kept as a photo of its own; the original stays in the store (undo)
  const id = newId("m");
  const blob = await new Promise((res) => big.toBlob(res, "image/jpeg", 0.94));
  await dbPut("media", { id, projectId: state.project.id, name: `${(pic.name || "Photo").replace(/\.[^.]+$/, "")} expanded.jpg`, type: "image/jpeg", blob, width: NW, height: NH, expandedFrom: layer.mediaId, added: Date.now() });
  await loadPicture(id);

  // Masks and the cut-out carried across: painted ones padded (nothing in the new parts), the gradient's and round's
  // shares moved
  const pad = async (maskId) => {
    const m = getPicture(maskId) || await loadPicture(maskId);
    if (!m) return maskId;
    const c = document.createElement("canvas");
    c.width = NW; c.height = NH;
    c.getContext("2d").drawImage(m.full || m.preview, px, py, pw, ph);
    const nid = newId("m");
    const mb = await new Promise((res) => c.toBlob(res, "image/png"));
    await dbPut("media", { id: nid, projectId: state.project.id, kind: "mask", name: "Mask.png", type: "image/png", blob: mb, width: NW, height: NH, added: Date.now() });
    await loadPicture(nid);
    return nid;
  };
  const ux = (s) => (s * iw - n.x0) * k / NW, uy = (s) => (s * ih - n.y0) * k / NH;
  const masks = [];
  for (const m of layer.masks || []) {
    const c = { ...m };
    if (PAINTED.includes(m.kind) && m.maskId) c.maskId = await pad(m.maskId);
    if (m.line) c.line = { ...m.line, x0: ux(m.line.x0), y0: uy(m.line.y0), x1: ux(m.line.x1), y1: uy(m.line.y1) };
    if (m.round) c.round = { ...m.round, cx: ux(m.round.cx), cy: uy(m.round.cy), rx: m.round.rx * iw * k / NW, ry: m.round.ry * ih * k / NH };
    masks.push(c);
  }
  const cutout = layer.cutout && layer.cutout.maskId ? { ...layer.cutout, maskId: await pad(layer.cutout.maskId) } : layer.cutout;

  // Placed so nothing moves: the same scale on screen, its middle where that part of the photo was
  const base = Math.max(W / NW, H / NH), stretch = crop.stretch || 1;
  const zoom = n.sx / k / (base * stretch);
  const [ox, oy] = turn(((n.x0 + bw / 2) - iw / 2) * n.sx, ((n.y0 + bh / 2) - ih / 2) * n.sy, crop.rotation || 0);
  Object.assign(crop, { zoom, x: (n.cx + ox - W / 2) / W, y: (n.cy + oy - H / 2) / H });
  if (crop.keystone) crop.keystone = { v: 0, h: 0 };
  layer.mediaId = id;
  layer.retouch = null;
  if (layer.masks) layer.masks = masks;
  if (cutout) layer.cutout = cutout;
  return true;
}
