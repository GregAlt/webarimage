import * as THREE from 'three';
import {discoLightsFragmentShader, discoLightsVertexShader} from "./discolights.js?v=3";
import {loadGLTF} from "./loader.js";
import {createOneShotTracker} from "./oneshottracker.js";

const ENABLE_TRACKING = false;//true;

const createSnowmanAnimator = snowmanScene => {
  const middlePivot = snowmanScene.getObjectByName('snowman_middle_pivot');
  const headPivot = snowmanScene.getObjectByName('snowman_head_pivot');
  if (!middlePivot || !headPivot) {
    throw new Error('The snowman model is missing its animation pivots.');
  }
  const middlePivotY = 0.82;
  return time => {
    const beat = time * 0.004;
    middlePivot.position.y = middlePivotY + 0.012 * (1 + Math.sin(beat * 2));
    middlePivot.rotation.set(
      0.025 * Math.sin(beat * 0.7),
      0.025 * Math.sin(beat * 0.5),
      0.07 * Math.sin(beat)
    );
    headPivot.rotation.set(
      0.045 * Math.sin(beat + 1),
      0,
      0.09 * Math.sin(beat + 0.6)
    );
  };
};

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
  let bgMusic;
  let updateSnowman;
  let anchorSet = false;
  const stopMusic = () => {
    if (!bgMusic) return;
    bgMusic.pause();
    bgMusic.removeAttribute('src');
    bgMusic.load();
    bgMusic = null;
  };
  const stopSession = () => {
    stopMusic();
    if (!session) return;
    const activeSession = session;
    session = null;
    activeSession.end().catch(error => console.warn('Unable to end background AR session:', error));
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopSession();
  });
  window.addEventListener('blur', stopSession);
  window.addEventListener('pagehide', stopSession);
  document.addEventListener('freeze', stopSession);

  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');
  renderer.setSize(window.innerWidth, window.innerHeight);
  document.body.appendChild(renderer.domElement);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xbbbbff, 1));
  const signLight = new THREE.DirectionalLight(0xffffff, 1.5);
  signLight.position.set(0, 2, 2);
  scene.add(signLight);
  anchorObject.visible = false;
  anchorObject.matrixAutoUpdate = false;
  scene.add(anchorObject);

  const discoLightPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(6, 3),
    new THREE.ShaderMaterial({
      uniforms: {uTime: {value: 0}},
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: discoLightsVertexShader,
      fragmentShader: discoLightsFragmentShader,
    })
  );
  discoLightPlane.position.set(-1.5, 1.5, -2);
  modelOrientation.rotation.set(-Math.PI / 2, 0, 0)
  anchorObject.add(modelOrientation);
  modelOrientation.add(discoLightPlane);

  // const axesHelper = new THREE.AxesHelper(1.0);
  // anchorObject.add(axesHelper); 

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
        discoLightPlane.material.uniforms.uTime.value = time;
        updateSnowman(time);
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
        stopMusic();
        session = null;
        anchorSet = false;
        oneShotTracker.reset();
        anchorObject.visible = false;
        startButton.disabled = false;
        status.textContent = 'AR session ended.';
      });
      await renderer.xr.setSession(session);
      const activeSession = session;
      activeSession.addEventListener('visibilitychange', () => {
        if (activeSession.visibilityState !== 'visible') stopSession();
      });
      if (!imageTrackingEnabled) {
        oneShotTracker.init(session);
      }
      status.textContent = imageTrackingEnabled
        ? 'Point the camera at the poster to place the snowman.'
        : 'Point the camera at the poster to scan it once.';

      renderer.setAnimationLoop((time, frame) => {
        discoLightPlane.material.uniforms.uTime.value = time;
        updateSnowman(time);
        if (document.hidden || (session && session.visibilityState !== 'visible')) {
          stopSession();
          return;
        }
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

              bgMusic = new Audio('Disco Santa Claus - Raindolls- 1978.mp3');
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
    loadGLTF('./snowman-rigged.glb'),
    loadGLTF('./sign.glb'),
    ENABLE_TRACKING ? (async () => {
      const image = new Image();
      image.src = './QR-For-Tracking.png';
      await image.decode();
      return createImageBitmap(image);
    })() : Promise.resolve(null),
  ]).then(([snowman, sign, bitmap]) => {
    imageBitmap = bitmap;
    updateSnowman = createSnowmanAnimator(snowman.scene);
    snowman.scene.scale.set(1, 1, 1); // gltf snowman is 1.6083m or about 5'3" tall, origin at center of base
    snowman.scene.position.set(-1, -0.2, -1);
    modelOrientation.add(snowman.scene);
    sign.scene.scale.set(1.2, 1.2, 1.2);    
    sign.scene.position.set(0, -0.2, 0);
    sign.scene.traverse(object => {
      if (!object.isMesh) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach(material => {
        if (material.name === 'Material.001' || material.name === 'Material.002') {
          material.color.multiplyScalar(2);
        }
      });
    });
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
