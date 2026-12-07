import * as THREE from 'three';
import {discoLightsFragmentShader, discoLightsVertexShader} from "./discolights.js?v=4";
import {loadGLTF} from "./loader.js";
import {createOneShotTracker} from "./oneshottracker.js";
import {createQuestCameraQRTracker} from "./questcameraqrtracker.js?v=1";

const ENABLE_TRACKING = true;
const WEBXR_UNAVAILABLE_MESSAGE = 'WebXR AR is unavailable. On Android, use WebXR-compatible browser. On iOS, open through Variant Launch.';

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
  const welcome = document.getElementById('welcome');
  const xrOverlay = document.getElementById('xr-overlay');
  const trackingPrompt = document.getElementById('tracking-prompt');
  const questCameraTestButton = document.getElementById('quest-camera-test');
  const questCameraReport = document.getElementById('quest-camera-report');
  const isQuestBrowser = /OculusBrowser/i.test(navigator.userAgent);
  let sceneReady = false;
  let arSupported = !ENABLE_TRACKING;
  let supportCheckComplete = !ENABLE_TRACKING;
  questCameraTestButton.hidden = !isQuestBrowser;
  questCameraTestButton.addEventListener('click', async () => {
    questCameraTestButton.disabled = true;
    questCameraReport.hidden = false;
    questCameraReport.textContent = 'Requesting the Quest headset camera...';
    status.textContent = 'Requesting Quest headset camera permission...';
    let stream;
    let report;
    const cameraRequestAttempts = [];
    const describeError = error => ({
      name: typeof error?.name === 'string' ? error.name : 'Error',
      message: typeof error?.message === 'string' ? error.message : String(error),
      ...(typeof error?.constraint === 'string' ? {constraint: error.constraint} : {}),
    });
    const describeTrack = (track, requestedDeviceId = null) => {
      const {deviceId, groupId, ...settings} = track.getSettings();
      const {deviceId: deviceIdConstraint, ...constraints} = track.getConstraints();
      const {deviceId: capabilityDeviceId, groupId: capabilityGroupId, ...capabilities} =
        typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
      return {
        label: track.label,
        readyState: track.readyState,
        settings: {
          ...settings,
          deviceIdPresent: Boolean(deviceId),
          deviceIdMatchesRequested: requestedDeviceId ? deviceId === requestedDeviceId : null,
          groupIdPresent: Boolean(groupId),
        },
        constraints: {
          ...constraints,
          deviceIdConstraintPresent: Boolean(deviceIdConstraint),
        },
        capabilities: {
          ...capabilities,
          deviceIdPresent: Boolean(capabilityDeviceId),
          groupIdPresent: Boolean(capabilityGroupId),
        },
      };
    };
    const requestCamera = async facingMode => {
      try {
        const result = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: facingMode === 'exact' ? {exact: 'environment'} : {ideal: 'environment'},
            width: {ideal: 1280},
            height: {ideal: 960},
          },
        });
        cameraRequestAttempts.push({facingMode, success: true});
        return result;
      } catch (error) {
        cameraRequestAttempts.push({facingMode, success: false, error: describeError(error)});
        throw error;
      }
    };

    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('navigator.mediaDevices.getUserMedia is unavailable.');
      }
      try {
        stream = await requestCamera('exact');
      } catch (error) {
        if (error?.name !== 'OverconstrainedError') throw error;
        stream = await requestCamera('ideal');
      }
      const track = stream.getVideoTracks()[0];
      if (!track) {
        throw new Error('The camera request returned no video track.');
      }

      const selectedTrack = describeTrack(track);
      const streamSummary = {
        active: stream.active,
        videoTrackCount: stream.getVideoTracks().length,
        audioTrackCount: stream.getAudioTracks().length,
        willBeStoppedAfterReport: true,
      };
      let availableVideoInputs;
      let deviceProbes = [];
      try {
        const videoDevices = (await navigator.mediaDevices.enumerateDevices())
          .filter(device => device.kind === 'videoinput');
        availableVideoInputs = videoDevices.map((device, index) => ({
          index,
          label: device.label,
        }));

        stream.getTracks().forEach(track => track.stop());
        stream = undefined;
        for (const [index, device] of videoDevices.entries()) {
          let deviceStream;
          try {
            if (!device.deviceId) {
              throw new Error('The browser did not expose a deviceId for this camera.');
            }
            deviceStream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: {
                deviceId: {exact: device.deviceId},
                width: {ideal: 1280},
                height: {ideal: 960},
              },
            });
            const deviceTrack = deviceStream.getVideoTracks()[0];
            if (!deviceTrack) {
              throw new Error('The camera request returned no video track.');
            }
            deviceProbes.push({
              index,
              label: device.label,
              success: true,
              track: describeTrack(deviceTrack, device.deviceId),
              willBeStoppedAfterProbe: true,
            });
          } catch (error) {
            deviceProbes.push({
              index,
              label: device.label,
              success: false,
              error: describeError(error),
            });
          } finally {
            if (deviceStream) {
              deviceStream.getTracks().forEach(track => track.stop());
            }
          }
        }
      } catch (error) {
        availableVideoInputs = {error: describeError(error)};
      }

      report = {
        success: true,
        secureContext: window.isSecureContext,
        userAgent: navigator.userAgent,
        cameraRequestAttempts,
        note: 'An ideal environment-facing request does not guarantee that the selected camera is the passthrough camera.',
        stream: streamSummary,
        track: selectedTrack,
        availableVideoInputs,
        deviceProbes,
      };
      status.textContent = 'Quest camera probe complete; test streams stopped. See per-camera results below.';
    } catch (error) {
      report = {
        success: false,
        secureContext: window.isSecureContext,
        userAgent: navigator.userAgent,
        cameraRequestAttempts,
        error: describeError(error),
      };
      status.textContent = `Quest camera probe failed: ${report.error.message}`;
    } finally {
      if (stream) {
        stream.getTracks().forEach(track => track.stop());
      }
      if (report?.success && cameraRequestAttempts.length > 1) {
        status.textContent = 'Probe used a fallback request; compare per-camera labels and facing modes below. Streams stopped.';
      }
      questCameraReport.textContent = JSON.stringify(report, null, 2);
      questCameraTestButton.disabled = false;
    }
  });
  const updateStartAvailability = () => {
    const canStart = sceneReady && (!ENABLE_TRACKING || (supportCheckComplete && arSupported));
    startButton.disabled = !canStart;
    if (!supportCheckComplete && ENABLE_TRACKING) return;
    if (ENABLE_TRACKING && !arSupported) return;
    status.textContent = canStart
      ? (ENABLE_TRACKING ? 'Ready to start AR.' : 'Ready to render the scene.')
      : (ENABLE_TRACKING ? 'Preparing AR...' : 'Preparing the scene...');
  };
  if (!ENABLE_TRACKING) {
    startButton.textContent = 'Render scene';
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
  const questCameraQRTracker = createQuestCameraQRTracker(qrWidthWithoutBorderInMeters);
  let trackingImage;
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
  const primeMusic = () => {
    const music = bgMusic = new Audio('Disco Santa Claus - Raindolls- 1978.mp3');
    music.loop = true;
    music.volume = 0.75;
    music.play().then(() => {
      if (!anchorSet) {
        music.pause();
        music.currentTime = 0;
      }
    }).catch(error => console.warn('Audio unlock failed:', error));
  };
  const stopSession = () => {
    stopMusic();
    questCameraQRTracker.stop();
    if (!session) return;
    const activeSession = session;
    session = null;
    activeSession.end().catch(error => console.warn('Unable to end background AR session:', error));
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopSession();
  });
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
    new THREE.PlaneGeometry(4, 3),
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
    welcome.hidden = true;
    trackingPrompt.hidden = true;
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
    let startupStage = 'checking WebXR support';

    try {
      if (!navigator.xr) {
        throw new Error(WEBXR_UNAVAILABLE_MESSAGE);
      }

      primeMusic();
      startupStage = 'navigator.xr.requestSession';
      const xrSession = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local'],
        optionalFeatures: ['image-tracking', 'camera-access', 'dom-overlay'],
        domOverlay: {root: xrOverlay},
        trackedImages: [{image: trackingImage, widthInMeters: targetWidthInMeters}],
      });
      startupStage = 'validating AR session';
      const imageTrackingEnabled = xrSession.enabledFeatures?.includes('image-tracking') ?? false;
      const cameraAccessEnabled = xrSession.enabledFeatures?.includes('camera-access') ?? false;
      const questCameraTracking = isQuestBrowser && !imageTrackingEnabled && !cameraAccessEnabled;
      const domOverlayEnabled = Boolean(xrSession.domOverlayState);
      if (!imageTrackingEnabled && !cameraAccessEnabled && !questCameraTracking) {
        await xrSession.end();
        throw new Error('The AR session started, but neither image-tracking nor camera-access was enabled.');
      }

      startupStage = 'addEventListener(end)';
      session = xrSession;
      session.addEventListener('end', () => {
        stopMusic();
        session = null;
        anchorSet = false;
        oneShotTracker.reset();
        questCameraQRTracker.stop();
        anchorObject.visible = false;
        trackingPrompt.hidden = true;
        welcome.hidden = false;
        startButton.disabled = !sceneReady || !arSupported;
        status.textContent = 'AR session ended. Tap Start AR to try again.';
      });
      startupStage = 'connecting AR session to renderer';
      await renderer.xr.setSession(session);
      const activeSession = session;
      startupStage = 'addEventListener(visibilitychange)';
      activeSession.addEventListener('visibilitychange', () => {
        if (activeSession.visibilityState !== 'visible') stopSession();
      });
      if (questCameraTracking) {
        startupStage = 'starting Quest camera QR tracker';
        await questCameraQRTracker.start();
      } else if (!imageTrackingEnabled) {
        startupStage = 'oneShotTracker.init';
        oneShotTracker.init(session);
      }
      trackingPrompt.textContent = questCameraTracking
        ? 'Quest QR placement is approximate. Keep the entire QR code in view and hold steady.'
        : 'Keep entire QR code in view. Move close enough for it to look clear, then hold steady.';
      trackingPrompt.hidden = !domOverlayEnabled;
      if (questCameraTracking) {
        status.textContent = 'Quest camera active; searching for QR code with approximate calibration.';
      }

      startupStage = 'renderer.setAnimationLoop';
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
                result => result.index === 0
                  && (result.trackingState === 'tracked' || result.trackingState === 'emulated')
              );
              const pose = imageResult && frame.getPose(imageResult.imageSpace, referenceSpace);
              if (pose) {
                const matrix = pose.transform.matrix;
                const isIdentity = matrix.every(
                  (value, index) => Math.abs(value - (index % 5 === 0 ? 1 : 0)) < 1e-6
                );
                if (!isIdentity) {
                  anchorMatrix = new THREE.Matrix4().fromArray(matrix);
                }
              }
            } else if (questCameraTracking) {
              anchorMatrix = questCameraQRTracker.detect(time, frame, referenceSpace);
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
              if (questCameraTracking) {
                questCameraQRTracker.stop();
              }
              anchorObject.visible = true;
              trackingPrompt.hidden = true;
              status.textContent = imageTrackingEnabled
                ? 'Poster anchored.'
                : questCameraTracking
                  ? 'QR detected; approximate Quest anchor set.'
                  : 'QR detected; fallback anchor set.';

              bgMusic.currentTime = 35;
              bgMusic.play().catch(err => console.warn('Audio blocked:', err));
            }
          }
        }

        renderer.render(scene, camera);
      });
    } catch (error) {
      stopSession();
      console.error(`Unable to start WebXR AR while ${startupStage}:`, error);
      trackingPrompt.hidden = true;
      welcome.hidden = false;
      const errorName = error?.name;
      let errorMessage;
      if (error === null) {
        errorMessage = 'WebXR rejected with null (no error details).';
      } else if (error === undefined) {
        errorMessage = 'WebXR rejected with undefined (no rejection reason).';
      } else if (typeof error === 'string') {
        errorMessage = error;
      } else {
        errorMessage = (typeof error?.message === 'string' && error.message)
          || (typeof error?.error === 'string' && error.error)
          || 'The WebXR runtime provided no error details.';
      }
      if (errorName === 'NotAllowedError') {
        status.textContent = 'Camera or AR access was denied. Allow access in site settings, then tap Start AR to try again.';
      } else if (errorMessage === WEBXR_UNAVAILABLE_MESSAGE) {
        status.textContent = WEBXR_UNAVAILABLE_MESSAGE;
      } else {
        status.textContent = `Unable to start AR while ${startupStage}: ${errorMessage}`;
      }
      startButton.disabled = !sceneReady || !arSupported;
    }
  };

  const checkARSupport = async () => {
    if (!navigator.xr || typeof navigator.xr.isSessionSupported !== 'function') {
      supportCheckComplete = true;
      arSupported = false;
      status.textContent = WEBXR_UNAVAILABLE_MESSAGE;
      updateStartAvailability();
      return;
    }
    try {
      arSupported = await navigator.xr.isSessionSupported('immersive-ar');
      supportCheckComplete = true;
      if (!arSupported) {
        status.textContent = WEBXR_UNAVAILABLE_MESSAGE;
      }
      updateStartAvailability();
    } catch (error) {
      console.error('Unable to check WebXR AR support:', error);
      supportCheckComplete = true;
      arSupported = false;
      status.textContent = WEBXR_UNAVAILABLE_MESSAGE;
      updateStartAvailability();
    }
  };

  startButton.addEventListener('click', start);
  if (ENABLE_TRACKING) {
    window.addEventListener('vlaunch-initialized', checkARSupport, {once: true});
    checkARSupport();
  }

  Promise.all([
    loadGLTF('./snowman-rigged.glb'),
    loadGLTF('./sign.glb'),
    ENABLE_TRACKING ? (async () => {
      const image = new Image();
      image.src = './QR-For-Tracking.png';
      await image.decode();
      if (!Number.isFinite(targetWidthInMeters) || targetWidthInMeters <= 0) {
        throw new Error('tracking image physical width must be positive.');
      }
      const maxImageDimension = 1024;
      const scale = Math.min(
        1,
        maxImageDimension / Math.max(image.naturalWidth, image.naturalHeight)
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.naturalWidth * scale);
      canvas.height = Math.round(image.naturalHeight * scale);
      if (canvas.width <= 100 || canvas.height <= 100) {
        throw new Error('tracking image dimensions must be greater than 100 pixels.');
      }
      const context = canvas.getContext('2d');
      if (!context) {
        throw new Error('Unable to prepare the QR image for AR tracking.');
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      if (
        !(pixels instanceof Uint8ClampedArray) ||
        pixels.length !== canvas.width * canvas.height * 4
      ) {
        throw new Error('The tracking image pixel data has an unexpected type or length.');
      }
      Object.defineProperties(pixels, {
        width: {value: canvas.width},
        height: {value: canvas.height},
      });
      if (pixels.width !== canvas.width || pixels.height !== canvas.height) {
        throw new Error('The tracking image pixel data has unexpected dimensions.');
      }
      if (window.VLaunch?.platform === 'ios') {
        return pixels;
      }
      return createImageBitmap(canvas);
    })() : Promise.resolve(null),
  ]).then(([snowman, sign, loadedTrackingImage]) => {
    trackingImage = loadedTrackingImage;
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
    sceneReady = true;
    updateStartAvailability();
    if (!ENABLE_TRACKING) start();
  }).catch(error => {
    console.error('Unable to prepare the AR scene:', error);
    status.textContent = ENABLE_TRACKING
      ? `Unable to prepare AR: ${error.message}`
      : `Unable to prepare scene: ${error.message}`;
  });
});
