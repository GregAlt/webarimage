import * as THREE from 'three';
import {loadGLTF} from "./loader.js";
import {createOneShotTracker} from "./oneshottracker.js";

const ENABLE_TRACKING = false;//true;

document.addEventListener('DOMContentLoaded', () => {
  const startButton = document.getElementById('start-button');
  const status = document.getElementById('status');
  if (!ENABLE_TRACKING) {
    startButton.textContent = 'Render scene';
    status.textContent = 'Preparing scene...';
  }
  const targetWidthInMeters = 0.168;
  const qrWidthWithoutBorderInMeters = 0.068; // measured from black pixel to black pixel
  const targetOffsetInMeters = -0.04;
  const qrOffsetInMeters = 0.09;
  const renderer = new THREE.WebGLRenderer({antialias: true, alpha: true});
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const anchorObject = new THREE.Group();
  const modelOrientation = new THREE.Group();
  const oneShotTracker = createOneShotTracker(renderer, qrWidthWithoutBorderInMeters);
  let imageBitmap;
  let session;
  let anchorSet = false;

  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xbbbbff, 1));
  scene.add(new THREE.AmbientLight(0xffffff, 1));
  const signLight = new THREE.DirectionalLight(0xffffff, 1.5);
  signLight.position.set(0, 2, 2);
  scene.add(signLight);
  anchorObject.visible = false;
  anchorObject.matrixAutoUpdate = false;
  scene.add(anchorObject);
  const checkerPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(3, 3),
    new THREE.ShaderMaterial({
      uniforms: {uTime: {value: 0}},
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: `
        varying vec2 vPlanePosition;
        void main() {
          vPlanePosition = position.xy;
          vec4 worldPosition = modelMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * worldPosition;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vPlanePosition;
        void main() {
          float t = uTime * 0.001;
          vec2 p = vPlanePosition;
          vec3 color = vec3(0.0);
          float coverage = 0.0;
          for (int i = 0; i < 18; i++) {
            float fi = float(i);
            vec2 center = vec2(
              sin(t * 0.45 + fi * 2.1),
              cos(t * 0.37 + fi * 1.7)
            ) * 1.15;
            float spot = 1.0 - smoothstep(0.12, 0.28, length(p - center));
            vec3 hue = 0.5 + 0.5 * cos(6.28318 * (fi / 18.0 + vec3(0.0, 0.33, 0.67)));
            color += hue * spot;
            coverage += spot;
          }
          gl_FragColor = vec4(color, min(coverage * 0.6, 0.9));
        }
      `,
    })
  );
  checkerPlane.rotation.x = -Math.PI / 2;
  checkerPlane.position.set(0, -2, -1.5);
  modelOrientation.rotation.set(-Math.PI / 2, 0, 0)
  anchorObject.add(modelOrientation);
  modelOrientation.add(checkerPlane);

  const axesHelper = new THREE.AxesHelper(1.0);
  anchorObject.add(axesHelper); 

  const start = async () => {
    startButton.disabled = true;
    if (!ENABLE_TRACKING) {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      camera.position.set(0, 5, 0);
      camera.up.set(0, 0, -1);
      camera.lookAt(0, 0, 0);
      anchorObject.visible = true;
      renderer.setAnimationLoop(time => {
        checkerPlane.material.uniforms.uTime.value = time;
        renderer.render(scene, camera);
      });
      status.textContent = 'Rendering scene without tracking.';
      return;
    }

    status.textContent = 'Starting AR...';
    
    try {
      if (!navigator.xr) {
        throw new Error('WebXR is not available in this browser.');
      }

      session = await navigator.xr.requestSession('immersive-ar', {
        optionalFeatures: ['image-tracking', 'camera-access'],
        trackedImages: [{image: imageBitmap, widthInMeters: targetWidthInMeters}],
      });
      const imageTrackingEnabled = session.enabledFeatures?.includes('image-tracking') ?? false;
      const cameraAccessEnabled = session.enabledFeatures?.includes('camera-access') ?? false;
      if (!imageTrackingEnabled && !cameraAccessEnabled) {
        await session.end();
        throw new Error('This browser must enable WebXR image-tracking or camera-access to track the QR poster.');
      }

      session.addEventListener('end', () => {
        anchorSet = false;
        oneShotTracker.reset();
        anchorObject.visible = false;
        startButton.disabled = false;
        status.textContent = 'AR session ended.';
      });
      await renderer.xr.setSession(session);
      if (!imageTrackingEnabled) {
        oneShotTracker.init(session);
      }
      status.textContent = imageTrackingEnabled
        ? 'Point the camera at the poster to place the snowman.'
        : 'Point the camera at the poster to scan it once.';

      renderer.setAnimationLoop((time, frame) => {
        checkerPlane.material.uniforms.uTime.value = time;
        if (frame && !anchorSet) {
          const referenceSpace = renderer.xr.getReferenceSpace();
          if (referenceSpace) {
            let anchorMatrix = null;
            if (imageTrackingEnabled) {
              const imageResult = frame.getImageTrackingResults().find(
                result => result.index === 0 && result.trackingState === 'tracked'
              );
              const pose = imageResult && frame.getPose(imageResult.imageSpace, referenceSpace);
              if (pose) {
                anchorMatrix = new THREE.Matrix4().fromArray(pose.transform.matrix);
              }
            } else {
              anchorMatrix = oneShotTracker.detect(time, frame, referenceSpace);
            }

            if (anchorMatrix) {
              // Force upright: keep yaw, force +90° pitch for wall, and zero out Z
              const _pos = new THREE.Vector3();
              const _quat = new THREE.Quaternion();
              const _scale = new THREE.Vector3();
              const _euler = new THREE.Euler();
              anchorMatrix.decompose(_pos, _quat, _scale);
              const _normal = (new THREE.Vector3(0, 1, 0)).applyQuaternion(_quat);
              const yaw = Math.atan2(_normal.x, _normal.z); // use atan2 to avoid gimbal lock
              _quat.setFromEuler(_euler.set(Math.PI / 2, yaw, 0, 'YXZ'));
              const _right = new THREE.Vector3(1, 0, 0).applyQuaternion(_quat);
              const rightShift = imageTrackingEnabled ? -targetOffsetInMeters : -qrOffsetInMeters;
              _pos.add(_right.multiplyScalar(rightShift)); // shift anchor to center of poster
              anchorMatrix.compose(_pos, _quat, _scale);              

              anchorObject.matrix.copy(anchorMatrix);
              anchorObject.matrixWorldNeedsUpdate = true;
              anchorSet = true;
              anchorObject.visible = true;
              status.textContent = imageTrackingEnabled ? 'Poster anchored.' : 'QR detected; fallback anchor set.';

              const bgMusic = new Audio('Disco Santa Claus - Raindolls- 1978.mp3');
              bgMusic.loop = true;
              bgMusic.volume = 0.75;
              bgMusic.currentTime = 35;
              bgMusic.play().catch(err => console.warn('Audio blocked:', err));
            }
          }
        }

        renderer.render(scene, camera);
      });
    } catch (error) {
      console.error('Unable to start WebXR AR:', error);
      status.textContent = `Unable to start AR: ${error.message}`;
      startButton.disabled = false;
    }
  };

  startButton.addEventListener('click', start);

  Promise.all([
    loadGLTF('./snowman.glb'),
    loadGLTF('./sign.glb'),
    ENABLE_TRACKING ? (async () => {
      const image = new Image();
      image.src = './QR-For-Tracking.png';
      await image.decode();
      return createImageBitmap(image);
    })() : Promise.resolve(null),
  ]).then(([snowman, sign, bitmap]) => {
    imageBitmap = bitmap;
    snowman.scene.scale.set(1, 1, 1); // gltf snowman is 1.6083m or about 5'3" tall, origin at center of base
    snowman.scene.position.set(-1, -0.2, -1);
    modelOrientation.add(snowman.scene);
    sign.scene.scale.set(1.2, 1.2, 1.2);    
    sign.scene.position.set(0, -0.2, 0);
    modelOrientation.add(sign.scene);
    startButton.disabled = false;
    status.textContent = ENABLE_TRACKING ? 'Ready to start AR.' : 'Preparing scene...';
    if (!ENABLE_TRACKING) start();
  }).catch(error => {
    console.error('Unable to prepare the AR scene:', error);
    status.textContent = ENABLE_TRACKING
      ? `Unable to prepare AR: ${error.message}`
      : `Unable to prepare scene: ${error.message}`;
  });
});
