export const discoLightsVertexShader = `
  varying vec2 vPlanePosition;
  void main() {
    vPlanePosition = position.xy;
    vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

export const discoLightsFragmentShader = `
// Temporary performance test: comment out this define to restore animated discs.
//#define DISCO_LIGHTS_PERFORMANCE_TEST
#ifdef DISCO_LIGHTS_PERFORMANCE_TEST
  void main() {
    gl_FragColor = vec4(0.35, 0.18, 0.55, 0.18);
  }
#else
  uniform float uTime;
  varying vec2 vPlanePosition;

  float hash21(vec2 point) {
    point = fract(point * vec2(123.34, 456.21));
    point += vec2(dot(point, point + vec2(45.32)));
    return fract(point.x * point.y);
  }

  vec3 hueToRgb(float hue) {
    return clamp(
      abs(fract(vec3(hue) + vec3(0.0, 0.666667, 0.333333)) * 6.0 - 3.0) - 1.0,
      0.0,
      1.0
    );
  }

  vec4 discPattern(vec2 point, vec2 cellSize, vec2 offset, float seed) {
    vec2 cell = (point - offset) / cellSize;
    vec2 cellId = floor(cell);
    vec2 localPosition = (fract(cell) - 0.5) * cellSize;
    float distanceSquared = dot(localPosition, localPosition);
    const float maxDiscExtent = 0.22 + 0.12;
    if (distanceSquared >= maxDiscExtent * maxDiscExtent) return vec4(0.0);

    vec2 repeatingCellId = mod(cellId, vec2(8.0));
    float cellRandom = hash21(repeatingCellId + vec2(seed, seed * 2.17));
    float radius = mix(0.13, 0.22, cellRandom);
    float hue = fract(cellRandom * 3.71 + seed * 0.137);
    float edgeFade = 1.0 - smoothstep(radius, radius + 0.12, sqrt(distanceSquared));
    return vec4(hueToRgb(hue) * edgeFade, edgeFade);
  }

  void main() {
    float animationTime = uTime * 0.001;
    vec2 travel = vec2(animationTime * 0.72, animationTime * 0.6);
    vec4 patternA = discPattern(vPlanePosition, vec2(1.5, 1.3), travel, 1.0);
    vec4 patternB = discPattern(
      vPlanePosition,
      vec2(1.7, 1.15),
      vec2(-travel.x * 0.82, travel.y * 1.25) + vec2(0.65, 0.35),
      3.0
    );
    vec4 patternC = discPattern(
      vPlanePosition,
      vec2(1.3, 1.5),
      travel * 1.12 + vec2(0.3, 0.75),
      5.0
    );
    vec3 accumulatedLight = patternA.rgb + patternB.rgb + patternC.rgb;
    float coverage = patternA.a + patternB.a + patternC.a;
    gl_FragColor = vec4(accumulatedLight, min(coverage * 0.6, 0.9));
  }
#endif
`;
