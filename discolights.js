export const discoLightsVertexShader = `
  varying vec2 vPlanePosition;
  void main() {
    vPlanePosition = position.xy;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

export const discoLightsFragmentShader = `
  uniform float uTime;
  varying vec2 vPlanePosition;
  void main() {
    const int numDiscs = 30;
    const float timeScale = 0.003;
    const float horizontalSpread = 3.0;
    const float horizontalSpeed = 0.45;
    const float horizontalPhaseStep = 2.1;
    const float horizontalSway = 1.15;
    const float verticalSpeed = 0.37;
    const float verticalPhaseStep = 1.7;
    const float verticalSway = 1.15;
    const vec2 discFadeRadii = vec2(0.12, 0.28);
    const float hueCycle = 6.28318;
    const vec3 huePhaseOffsets = vec3(0.0, 0.33, 0.67);
    const float opacityScale = 0.6;
    const float maxOpacity = 0.9;

    // Scale the millisecond timestamp into the shader's animation clock.
    float animationTime = uTime * timeScale;
    vec2 planePoint = vPlanePosition;
    vec3 accumulatedLight = vec3(0.0);
    float coverage = 0.0;
    for (int i = 0; i < numDiscs; i++) {
      float discIndex = float(i);
      vec2 discCenter = vec2(
        (discIndex / float(numDiscs - 1) - 0.5) * horizontalSpread +
          sin(animationTime * horizontalSpeed + discIndex * horizontalPhaseStep) * horizontalSway,
        cos(animationTime * verticalSpeed + discIndex * verticalPhaseStep) * verticalSway
      );
      float edgeFade = 1.0 - smoothstep(discFadeRadii.x, discFadeRadii.y, length(planePoint - discCenter));
      vec3 discColor = 0.5 + 0.5 * cos(hueCycle * (discIndex / float(numDiscs) + huePhaseOffsets));
      accumulatedLight += discColor * edgeFade;
      coverage += edgeFade;
    }
    gl_FragColor = vec4(accumulatedLight, min(coverage * opacityScale, maxOpacity));
  }
`;
