import * as THREE from 'three';
import {discoLightsFragmentShader, discoLightsVertexShader} from "./discolights.js";
import {loadGLTF} from "./loader.js";
import {createOneShotTracker} from "./oneshottracker.js";

const ENABLE_TRACKING = false;//true;

const createSnowmanRig = snowmanScene => {
  const snowmanMesh = snowmanScene.getObjectByName('snowman_body');
  if (!snowmanMesh?.isMesh || !snowmanMesh.geometry.attributes.position) {
    throw new Error('The snowman model is missing its expected mesh geometry.');
  }

  const sourceGeometry = snowmanMesh.geometry;
  const position = sourceGeometry.attributes.position;
  const uv = sourceGeometry.attributes.uv;
  const index = sourceGeometry.index;
  const material = Array.isArray(snowmanMesh.material)
    ? snowmanMesh.material[0]
    : snowmanMesh.material;
  const textureImage = material.map?.image;
  if (!uv || !textureImage) {
    throw new Error('The snowman model is missing its scarf texture coordinates or color map.');
  }
  const textureWidth = textureImage.width || textureImage.naturalWidth;
  const textureHeight = textureImage.height || textureImage.naturalHeight;
  const textureCanvas = document.createElement('canvas');
  textureCanvas.width = textureWidth;
  textureCanvas.height = textureHeight;
  const textureContext = textureCanvas.getContext('2d');
  if (!textureContext || !textureWidth || !textureHeight) {
    throw new Error('Unable to inspect the snowman color map for its scarf.');
  }
  textureContext.drawImage(textureImage, 0, 0, textureWidth, textureHeight);
  const texturePixels = textureContext.getImageData(0, 0, textureWidth, textureHeight).data;
  const textureVScale = material.map.flipY ? -1 : 1;
  const triangles = [[], [], []];
  const baseBall = {centerY: 0.34, radius: 0.34};
  const middleBall = {centerY: 0.82, radius: 0.27};
  const headBall = {centerY: 1.20, radius: 0.22};
  const bodyParts = [
    baseBall,
    middleBall,
    headBall,
  ];
  const center = new THREE.Vector3();
  const vertexCount = position.count;
  const triangleIndexCount = index ? index.count : vertexCount;
  const parent = new Uint32Array(vertexCount);
  const rank = new Uint8Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;

  const findRoot = vertexIndex => {
    let root = vertexIndex;
    while (parent[root] !== root) root = parent[root];
    while (parent[vertexIndex] !== vertexIndex) {
      const next = parent[vertexIndex];
      parent[vertexIndex] = root;
      vertexIndex = next;
    }
    return root;
  };
  const joinVertices = (first, second) => {
    let firstRoot = findRoot(first);
    let secondRoot = findRoot(second);
    if (firstRoot === secondRoot) return;
    if (rank[firstRoot] < rank[secondRoot]) {
      parent[firstRoot] = secondRoot;
    } else if (rank[firstRoot] > rank[secondRoot]) {
      parent[secondRoot] = firstRoot;
    } else {
      parent[secondRoot] = firstRoot;
      rank[firstRoot]++;
    }
  };

  for (let i = 0; i < triangleIndexCount; i += 3) {
    const first = index ? index.getX(i) : i;
    const second = index ? index.getX(i + 1) : i + 1;
    const third = index ? index.getX(i + 2) : i + 2;
    joinVertices(first, second);
    joinVertices(second, third);
  }

  const components = new Map();
  for (let i = 0; i < vertexCount; i++) {
    const root = findRoot(i);
    let component = components.get(root);
    if (!component) {
      component = {count: 0, x: 0, y: 0, z: 0, warmTexels: 0};
      components.set(root, component);
    }
    component.count++;
    component.x += position.getX(i);
    component.y += position.getY(i);
    component.z += position.getZ(i);
    const textureX = Math.min(textureWidth - 1, Math.max(0, Math.floor(uv.getX(i) * textureWidth)));
    const textureV = textureVScale < 0 ? 1 - uv.getY(i) : uv.getY(i);
    const textureY = Math.min(textureHeight - 1, Math.max(0, Math.floor(textureV * textureHeight)));
    const pixelOffset = (textureY * textureWidth + textureX) * 4;
    const red = texturePixels[pixelOffset];
    const green = texturePixels[pixelOffset + 1];
    const blue = texturePixels[pixelOffset + 2];
    if (
      red > 80 &&
      ((red > green * 1.25 && red > blue * 1.2) ||
        (red > green + 8 && green > blue + 8))
    ) {
      component.warmTexels++;
    }
  }

  const componentParts = new Map();
  components.forEach((component, root) => {
    center.set(
      component.x / component.count,
      component.y / component.count,
      component.z / component.count
    );
    const isArm = Math.abs(center.x) > 0.30 &&
      Math.abs(center.z) < 0.14 &&
      center.y > 0.55 &&
      center.y < 1.30;
    const isScarf = center.y > 0.40 &&
      center.y < 1.17 &&
      Math.abs(center.x) < 0.30 &&
      component.warmTexels / component.count > 0.5;
    let partIndex = 0;
    let closestSurface = Infinity;
    bodyParts.forEach((part, candidateIndex) => {
      const distance = Math.sqrt(
        center.x ** 2 +
        (center.y - part.centerY) ** 2 +
        center.z ** 2
      );
      const surfaceDistance = Math.abs(distance - part.radius);
      if (surfaceDistance < closestSurface) {
        closestSurface = surfaceDistance;
        partIndex = candidateIndex;
      }
    });
    if (isArm || isScarf) partIndex = 1;
    componentParts.set(root, partIndex);
  });

  for (let i = 0; i < triangleIndexCount; i += 3) {
    const first = index ? index.getX(i) : i;
    const second = index ? index.getX(i + 1) : i + 1;
    const third = index ? index.getX(i + 2) : i + 2;
    triangles[componentParts.get(findRoot(first))].push(first, second, third);
  }

  const createPartGeometry = (vertexIndices, pivotY = 0) => {
    if (!vertexIndices.length) {
      throw new Error('The snowman model has an empty articulated body part.');
    }
    const geometry = new THREE.BufferGeometry();
    Object.entries(sourceGeometry.attributes).forEach(([name, attribute]) => {
      const values = new attribute.array.constructor(vertexIndices.length * attribute.itemSize);
      vertexIndices.forEach((vertexIndex, i) => {
        for (let component = 0; component < attribute.itemSize; component++) {
          let value = attribute.array[vertexIndex * attribute.itemSize + component];
          if (name === 'position' && component === 1) value -= pivotY;
          values[i * attribute.itemSize + component] = value;
        }
      });
      geometry.setAttribute(
        name,
        new THREE.BufferAttribute(values, attribute.itemSize, attribute.normalized)
      );
    });
    geometry.computeBoundingSphere();
    return geometry;
  };

  const middlePivotY = middleBall.centerY;
  const headPivotY = headBall.centerY;
  const middleGeometry = createPartGeometry(triangles[1], middlePivotY);
  const headGeometry = createPartGeometry(triangles[2], headPivotY);
  snowmanMesh.geometry = createPartGeometry(triangles[0]);
  sourceGeometry.dispose();

  const middlePivot = new THREE.Group();
  middlePivot.position.y = middlePivotY;
  snowmanMesh.add(middlePivot);
  const middleMesh = new THREE.Mesh(middleGeometry, snowmanMesh.material);
  middleMesh.name = 'snowman_middle_body';
  middlePivot.add(middleMesh);

  const headPivot = new THREE.Group();
  headPivot.position.y = headPivotY - middlePivotY;
  middlePivot.add(headPivot);
  const headMesh = new THREE.Mesh(headGeometry, snowmanMesh.material);
  headMesh.name = 'snowman_head';
  headPivot.add(headMesh);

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
    updateSnowman = createSnowmanRig(snowman.scene);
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
