import * as Cesium from 'cesium';

export function createSkyBox(sources) {
  return new Cesium.SkyBox({ sources });
}
