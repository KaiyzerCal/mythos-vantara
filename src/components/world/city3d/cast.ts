// The rigged characters (KayKit Adventurers, CC0: public/models/kaykit/LICENSE.txt), weapons removed and
// trimmed to the few movements the city uses. Until they load, or if they cannot, the simple bodies stand in.
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
import { hash } from "./kit";
import type { Gesture, Rig } from "./people";

const LOOKS = ["knight", "mage", "rogue", "rogue_hooded"] as const;
const HEIGHT = 1.35;
// The pack is drawn with big heads and stubby legs. These bring it to grown-up proportions.
const HEAD = 0.46, LEGS = 1.7, ARMS = 1.05, SLIM = 0.9;
const LEG_LENGTH = 0.52; // hips to ground in the pack's own units
export type Cast = Record<(typeof LOOKS)[number], GLTF>;

let loading: Promise<Cast> | null = null;
export function loadCast(): Promise<Cast> {
  loading ??= Promise.all(LOOKS.map((look) => new GLTFLoader().loadAsync(`/models/kaykit/${look}.glb`).then((g) => [look, g] as const)))
    .then((all) => Object.fromEntries(all) as Cast)
    .catch((e) => { loading = null; throw e; });
  return loading;
}

/** You are the knight and MAVIS the mage. Everyone else gets one of the other looks, always the same one. */
export const lookFor = (id: string) =>
  id === "operator" ? "knight" : id === "mavis" ? "mage" : id === "nora" ? "rogue" : LOOKS[1 + (hash(id) % (LOOKS.length - 1))];

const CLIP: Record<Gesture, string> = {
  idle: "Idle", look: "Idle", think: "Idle", listen: "Idle", talk: "Interact", wave: "Interact",
  bow: "Interact", cheer: "Cheer", stretch: "Spellcast_Raise",
};
export const clipFor = (act: Gesture, speed: number) => (speed > 1.6 ? "Running_A" : speed > 0 ? "Walking_A" : CLIP[act]);

export function makeRig(cast: Cast, id: string, color: string): Rig {
  const source = cast[lookFor(id)], scene = clone(source.scene) as THREE.Group;
  const box = new THREE.Box3().setFromObject(source.scene);
  // loaded bone names lose their dots: "upperleg.l" is "upperlegl"
  const bones = (...names: string[]) => names.map((n) => scene.getObjectByName(n)).filter((b): b is THREE.Object3D => !!b);
  const head = bones("head"), legs = bones("upperlegl", "upperlegr"), arms = bones("upperarml", "upperarmr");
  // longer legs would sink into the street, so the whole rig is lifted by what they gained
  const lift = (LEGS - 1) * LEG_LENGTH;
  scene.getObjectByName("root")?.position.setY(lift);
  const neck = head[0] ? head[0].getWorldPosition(new THREE.Vector3()).y : box.max.y;
  const size = HEIGHT / Math.max(0.01, neck - lift + (box.max.y - neck) * HEAD + lift - box.min.y);
  scene.scale.set(size * SLIM, size, size * SLIM);
  // the clips set every bone's scale each frame, so this is applied again after each one
  const shape = () => {
    for (const b of head) b.scale.setScalar(HEAD);
    for (const b of legs) b.scale.y = LEGS;
    for (const b of arms) b.scale.y = ARMS;
    const root = scene.getObjectByName("root");
    if (root) root.position.y = lift;
  };
  // a wash of the resident's own colour, so two of the same look are still told apart
  const wash = new THREE.Color("#ffffff").lerp(new THREE.Color(color), id === "operator" ? 0.15 : 0.35);
  scene.traverse((o) => {
    const m = o as THREE.SkinnedMesh;
    if (!m.isMesh) return;
    const mat = (m.material as THREE.MeshStandardMaterial).clone();
    mat.color.copy(wash);
    mat.emissive.set("#ffffff");
    mat.emissiveMap = mat.map; // readable faces in the night city
    mat.emissiveIntensity = 0.22;
    m.material = mat;
    m.castShadow = true;
    m.frustumCulled = false;
    m.raycast = () => {};
  });
  const mixer = new THREE.AnimationMixer(scene);
  const actions = Object.fromEntries(source.animations.map((a) => [a.name, mixer.clipAction(a)]));
  actions.Idle?.play();
  mixer.update((hash(id) % 100) / 50); // not everyone breathing in step
  shape();
  return { scene, mixer, actions, playing: "Idle", shape };
}

/** Moves a rigged body on, fading into the movement this moment calls for. */
export function playRig(rig: Rig, dt: number, speed: number, act: Gesture, still: boolean) {
  const want = still ? "Idle" : clipFor(act, speed);
  const next = rig.actions[want];
  if (next && rig.playing !== want) {
    next.reset().fadeIn(0.2).play();
    rig.actions[rig.playing]?.fadeOut(0.2);
    rig.playing = want;
  }
  rig.mixer.update(still ? 0 : dt);
  rig.shape();
}
