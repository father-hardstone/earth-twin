import * as Cesium from 'cesium';

// --- Configuration ---
const WIDTH = 180;               // Canvas downsample width (1 pixel = 2 degrees longitude)
const HEIGHT = 90;               // Canvas downsample height (1 pixel = 2 degrees latitude)
const BRIGHTNESS_THRESHOLD = 90; // Threshold to identify white/gray cloud pixels
const CLOUD_ALTITUDE = 6000;     // Designated physical altitude in meters
const CLOUD_SIZE = 260000;       // maximumSize XY in meters to ensure neighborhood overlap
const CLOUD_THICKNESS = 4000;    // maximumSize Z thickness in meters
const WIND_SPEED = 0.03;         // Degrees longitude incremented per frame

/**
 * Generates the NASA GIBS WMS URL for a single global equirectangular image.
 */
function getGlobalCloudImageUrl() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1); // Yesterday's date to ensure data is fully compiled
  const time = d.toISOString().slice(0, 10);
  
  // WMS 1.3.0 EPSG:4326 uses Lat,Lon bounding box order (-90,-180,90,180)
  return `https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0&LAYERS=MODIS_Terra_CorrectedReflectance_TrueColor&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${WIDTH}&HEIGHT=${HEIGHT}&FORMAT=image/jpeg&TIME=${time}`;
}

/**
 * Initializes the extremely stable, native Hybrid API-to-Volumetric cloud layer.
 * Completely avoids WebGL fragment shaders in favor of native Cesium Cumulus primitives.
 */
export function add3DCloudLayers(viewer, opts = {}) {
  const scene = viewer.scene;
  
  // Create the native container
  const clouds = new Cesium.CloudCollection();
  scene.primitives.add(clouds);
  
  let isVisible = opts.visible ?? true;
  clouds.show = false; // Hide until parsing completes

  const cloudsState = [];
  let preRenderListener = null;

  // Fetch the real-time API global tile
  const url = getGlobalCloudImageUrl();
  const img = new Image();
  img.crossOrigin = 'anonymous';

  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      const ctx = canvas.getContext('2d');
      
      // Draw image onto canvas to extract low-res data
      ctx.drawImage(img, 0, 0, WIDTH, HEIGHT);
      
      const imageData = ctx.getImageData(0, 0, WIDTH, HEIGHT);
      const data = imageData.data;
      
      const lonStep = 360 / WIDTH;
      const latStep = 180 / HEIGHT;

      // Extract coordinates from Luma thresholds
      for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
          const i = (y * WIDTH + x) * 4;
          
          const brightness = data[i] * 0.299 + data[i+1] * 0.587 + data[i+2] * 0.114;
          
          if (brightness > BRIGHTNESS_THRESHOLD) {
            let lat = 90 - (y * latStep) - (latStep / 2);
            let lon = -180 + (x * lonStep) + (lonStep / 2);

            // Clamp poles
            if (lat > 85) lat = 89;
            if (lat < -85) lat = -89;

            const position = Cesium.Cartesian3.fromDegrees(lon, lat, CLOUD_ALTITUDE);
            
            const cloud = clouds.add({
              position: position,
              scale: new Cesium.Cartesian2(CLOUD_SIZE, CLOUD_SIZE),
              maximumSize: new Cesium.Cartesian3(CLOUD_SIZE, CLOUD_SIZE, CLOUD_THICKNESS),
              slice: (Math.random() * 2.0) - 1.0,
              cloudType: Cesium.CloudType.CUMULUS
            });

            cloud.brightness = 0.8 + Math.random() * 0.2;
            cloudsState.push({ cloud, lat, lon });
          }
        }
      }

      // Apply pending visibility state
      clouds.show = isVisible;

      // Instantiate scratch variable to prevent Garbage Collection pauses
      const scratchCartesian = new Cesium.Cartesian3();

      // Atmospheric Flow Animation
      preRenderListener = scene.preRender.addEventListener(() => {
        if (!clouds.show) return;

        for (let i = 0; i < cloudsState.length; i++) {
          const state = cloudsState[i];
          
          // Drift and wrap-around
          state.lon += WIND_SPEED;
          if (state.lon > 180) {
            state.lon -= 360;
          }
          
          // Allocation-free update
          Cesium.Cartesian3.fromDegrees(state.lon, state.lat, CLOUD_ALTITUDE, Cesium.Ellipsoid.WGS84, scratchCartesian);
          state.cloud.position = scratchCartesian;
        }
      });

    } catch (e) {
      console.warn('Failed to parse hybrid cloud data array:', e);
    }
  };

  img.onerror = () => {
    console.warn('Failed to fetch real-time global cloud API image.');
  };

  img.src = url;

  return {
    setVisible(visible) {
      isVisible = visible;
      clouds.show = isVisible;
    },
    destroy() {
      try {
        if (preRenderListener) scene.preRender.removeEventListener(preRenderListener);
      } catch (e) {}
      try {
        scene.primitives.remove(clouds);
      } catch (e) {}
    }
  };
}
