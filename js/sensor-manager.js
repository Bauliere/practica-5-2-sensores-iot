const vector = (value, at) => ({
  x: Number.isFinite(value?.x) ? value.x : null,
  y: Number.isFinite(value?.y) ? value.y : null,
  z: Number.isFinite(value?.z) ? value.z : null,
  at
});
const number = value => Number.isFinite(value) ? value : null;

export class SensorManager {
  constructor(onOrientation, onMotion, onScreen, target = globalThis) {
    this.target = target;
    this.screen = () => {
      const angle = target.screen?.orientation?.angle ?? target.orientation ?? 0;
      return ((angle % 360) + 360) % 360;
    };
    this.orientation = event => onOrientation({
      alpha: number(event.alpha), beta: number(event.beta), gamma: number(event.gamma),
      screen: this.screen(), at: target.performance.now()
    });
    this.motion = event => {
      const at = target.performance.now();
      onMotion({
        linear: vector(event.acceleration, at), gravity: vector(event.accelerationIncludingGravity, at),
        rotation: {
          alpha: number(event.rotationRate?.alpha), beta: number(event.rotationRate?.beta),
          gamma: number(event.rotationRate?.gamma)
        }
      });
    };
    this.rotation = () => onScreen(this.screen());
    this.version = 0;
    this.active = false;
  }

  async start() {
    if (this.active) return { motion: Boolean(this.target.DeviceMotionEvent) };
    const version = ++this.version;
    const { DeviceOrientationEvent: Orientation, DeviceMotionEvent: Motion } = this.target;
    if (!this.target.isSecureContext) throw Error('Abre la página por HTTPS para usar sensores.');
    if (!Orientation) throw Error('Este navegador carece de sensor de orientación.');
    const permit = async type => !type ? false : typeof type.requestPermission !== 'function'
      || (await type.requestPermission()) === 'granted';
    // Ambas llamadas conservan la activación transitoria del mismo clic en iOS.
    const [orientation, motion] = await Promise.allSettled([permit(Orientation), permit(Motion)]);
    if (version !== this.version) return null;
    if (orientation.status !== 'fulfilled' || !orientation.value) {
      throw Error('Permiso de orientación denegado. Actívalo en la configuración del sitio.');
    }
    this.target.addEventListener('deviceorientation', this.orientation);
    if (motion.status === 'fulfilled' && motion.value) this.target.addEventListener('devicemotion', this.motion);
    this.target.screen?.orientation?.addEventListener?.('change', this.rotation);
    this.target.addEventListener('orientationchange', this.rotation);
    this.active = true;
    return { motion: motion.status === 'fulfilled' && motion.value };
  }

  stop() {
    ++this.version;
    this.target.removeEventListener('deviceorientation', this.orientation);
    this.target.removeEventListener('devicemotion', this.motion);
    this.target.screen?.orientation?.removeEventListener?.('change', this.rotation);
    this.target.removeEventListener('orientationchange', this.rotation);
    this.active = false;
  }
}
