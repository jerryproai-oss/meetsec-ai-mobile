export interface UserLocation {
  label: string;
  latitude?: number;
  longitude?: number;
  accuracy?: number;
  source: 'gps' | 'manual';
  updatedAt: number;
}

const LOCATION_STORAGE_KEY = 'xiaojiaren_location';

export const loadUserLocation = (): UserLocation | null => {
  try {
    const raw = localStorage.getItem(LOCATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.label === 'string' && parsed.label.trim()) {
      return parsed as UserLocation;
    }
    return null;
  } catch {
    return null;
  }
};

export const saveUserLocation = (location: UserLocation | null): void => {
  try {
    if (!location) {
      localStorage.removeItem(LOCATION_STORAGE_KEY);
    } else {
      localStorage.setItem(LOCATION_STORAGE_KEY, JSON.stringify(location));
    }
  } catch {
    // ignore storage errors
  }
};

const formatReverseGeocodeLabel = (data: any, lat: number, lon: number): string => {
  const parts = [
    data?.countryName,
    data?.principalSubdivision,
    data?.city,
    data?.locality,
  ]
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean);

  // Deduplicate adjacent or identical administrative names (e.g. 台北市 + 台北市)
  const unique: string[] = [];
  for (const part of parts) {
    if (!unique.some((u) => u === part || u.includes(part) || part.includes(u))) {
      unique.push(part);
    } else if (unique.length > 0 && part.length > unique[unique.length - 1].length && part.includes(unique[unique.length - 1])) {
      unique[unique.length - 1] = part;
    }
  }

  if (unique.length > 0) {
    return unique.join(' ');
  }
  return `緯度 ${lat.toFixed(4)}, 經度 ${lon.toFixed(4)}`;
};

const requestPosition = (options: PositionOptions): Promise<GeolocationPosition> =>
  new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });

export const detectCurrentLocation = async (): Promise<UserLocation> => {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new Error('此瀏覽器不支援定位功能，請改用手動輸入地點。');
  }

  let position: GeolocationPosition;
  try {
    // Request fresh high-accuracy fix (GPS / nearby Wi-Fi) instead of stale cached IP location
    position = await requestPosition({
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 0,
    });
  } catch (err: any) {
    if (err?.code === 1 /* PERMISSION_DENIED */) {
      throw new Error('定位權限被拒絕，請允許瀏覽器位置權限或手動輸入地點。');
    }
    try {
      // Fallback to network-based positioning if high-accuracy scan times out on desktop
      position = await requestPosition({
        enableHighAccuracy: false,
        timeout: 8000,
        maximumAge: 0,
      });
    } catch (fallbackErr: any) {
      switch (fallbackErr?.code) {
        case 1:
          throw new Error('定位權限被拒絕，請允許瀏覽器位置權限或手動輸入地點。');
        case 2:
          throw new Error('目前無法取得裝置位置資訊，請稍後再試或手動輸入。');
        case 3:
          throw new Error('取得位置逾時，請稍後再試或手動輸入地點。');
        default:
          throw new Error('無法取得位置，請改用手動輸入地點。');
      }
    }
  }

  const { latitude, longitude, accuracy } = position.coords;
  let label = `緯度 ${latitude.toFixed(4)}, 經度 ${longitude.toFixed(4)}`;

  try {
    const resp = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=zh-Hant`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (resp.ok) {
      const data = await resp.json();
      label = formatReverseGeocodeLabel(data, latitude, longitude);
    }
  } catch {
    // Graceful fallback to coordinates label
  }

  const loc: UserLocation = {
    label,
    latitude,
    longitude,
    accuracy: typeof accuracy === 'number' && Number.isFinite(accuracy) ? Math.round(accuracy) : undefined,
    source: 'gps',
    updatedAt: Date.now(),
  };
  saveUserLocation(loc);
  return loc;
};
