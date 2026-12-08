import * as THREE from 'three';
import jsQR from 'jsqr';

const REFERENCE_WIDTH = 1280;
const REFERENCE_HEIGHT = 960;
const APPROX_FOCAL_LENGTH_PIXELS = 850;
const APPROX_CAMERA_FORWARD_OFFSET_METERS = 0.055;
const SCAN_INTERVAL_MS = 250;

// Approximate one-camera model; assumes the optical axis is headset-forward.
function computeQRWorldMatrix(
  location,
  width,
  height,
  physicalWidthMeters,
  projectionMatrix,
  cameraWorldMatrix
) {
  const fx = (projectionMatrix[0] * width) / 2;
  const fy = (projectionMatrix[5] * height) / 2;
  const cx = ((1 - projectionMatrix[8]) * width) / 2;
  const cy = ((1 + projectionMatrix[9]) * height) / 2;
  const {
    topLeftCorner: tl,
    topRightCorner: tr,
    bottomRightCorner: br,
    bottomLeftCorner: bl,
  } = location;

  const topPx = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const bottomPx = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftPx = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightPx = Math.hypot(br.x - tr.x, br.y - tr.y);
  const avgPx = (topPx + bottomPx + leftPx + rightPx) / 4;
  const depth = (fx * physicalWidthMeters) / avgPx;

  const centerX = (tl.x + tr.x + br.x + bl.x) / 4;
  const centerY = (tl.y + tr.y + br.y + bl.y) / 4;
  const posCam = new THREE.Vector3(
    ((centerX - cx) / fx) * depth,
    -((centerY - cy) / fy) * depth,
    -depth
  );
  const right2D = new THREE.Vector2(
    (tr.x + br.x) / 2 - (tl.x + bl.x) / 2,
    -((tr.y + br.y) / 2 - (tl.y + bl.y) / 2)
  ).normalize();
  const up2D = new THREE.Vector2(
    (tl.x + tr.x) / 2 - (bl.x + br.x) / 2,
    -((tl.y + tr.y) / 2 - (bl.y + br.y) / 2)
  ).normalize();

  const horizontalScale = Math.min(1, ((topPx + bottomPx) / 2) / avgPx);
  const verticalScale = Math.min(1, ((leftPx + rightPx) / 2) / avgPx);
  const yaw = Math.acos(horizontalScale) * Math.sign(rightPx - leftPx);
  const pitch = Math.acos(verticalScale) * Math.sign(topPx - bottomPx);
  const xAxis = new THREE.Vector3(right2D.x, right2D.y, Math.sin(yaw)).normalize();
  const zAxis = new THREE.Vector3(-up2D.x, -up2D.y, Math.sin(pitch)).normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  zAxis.crossVectors(xAxis, yAxis).normalize();

  const localMatrix = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  localMatrix.setPosition(posCam);
  return cameraWorldMatrix.clone().multiply(localMatrix);
}

export function createQuestCameraQRTracker(physicalWidthMeters) {
  const isQuestBrowser = /OculusBrowser/i.test(navigator.userAgent);
  let stream = null;
  let video = null;
  let canvas = null;
  let context = null;
  let lastScanTime = 0;

  const stop = () => {
    if (video) {
      video.pause();
      video.srcObject = null;
    }
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
    }
    stream = null;
    video = null;
    canvas = null;
    context = null;
    lastScanTime = 0;
  };

  return {
    shouldUseFallback(enabledFeatures) {
      return isQuestBrowser
        && !enabledFeatures?.includes('image-tracking')
        && !enabledFeatures?.includes('camera-access');
    },

    async start() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error('Quest camera tracking requires navigator.mediaDevices.getUserMedia.');
      }
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: {exact: 'environment'},
          width: {ideal: REFERENCE_WIDTH},
          height: {ideal: REFERENCE_HEIGHT},
        },
      });
      video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = stream;
      await video.play();
      if (!video.videoWidth || !video.videoHeight) {
        throw new Error('Quest camera stream started without usable video dimensions.');
      }
      canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      context = canvas.getContext('2d', {willReadFrequently: true});
      if (!context) {
        throw new Error('Unable to read frames from the Quest camera stream.');
      }
    },

    stop,

    detect(time, frame, referenceSpace) {
      if (
        !video
        || !context
        || video.readyState < 2
        || time - lastScanTime < SCAN_INTERVAL_MS
      ) {
        return null;
      }
      lastScanTime = time;

      const viewerPose = frame.getViewerPose(referenceSpace);
      if (!viewerPose) return null;

      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = context.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(image.data, canvas.width, canvas.height, {
        inversionAttempts: 'dontInvert',
      });
      if (!code) return null;

      const fx = APPROX_FOCAL_LENGTH_PIXELS * (canvas.width / REFERENCE_WIDTH);
      const fy = APPROX_FOCAL_LENGTH_PIXELS * (canvas.height / REFERENCE_HEIGHT);
      const projectionMatrix = new Float32Array(16);
      projectionMatrix[0] = 2 * fx / canvas.width;
      projectionMatrix[5] = 2 * fy / canvas.height;
      projectionMatrix[8] = 0;
      projectionMatrix[9] = 0;

      const cameraWorldMatrix = new THREE.Matrix4()
        .fromArray(viewerPose.transform.matrix)
        .multiply(new THREE.Matrix4().makeTranslation(
          0,
          0,
          -APPROX_CAMERA_FORWARD_OFFSET_METERS
        ));
      return computeQRWorldMatrix(
        code.location,
        canvas.width,
        canvas.height,
        physicalWidthMeters,
        projectionMatrix,
        cameraWorldMatrix
      );
    },
  };
}
