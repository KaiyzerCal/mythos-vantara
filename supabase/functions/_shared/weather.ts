// Current weather and the next few hours from Open-Meteo, which needs no API key.
const SKY: Record<number, string> = {
  0: "clear", 1: "mostly clear", 2: "partly cloudy", 3: "overcast", 45: "fog", 48: "freezing fog", 51: "light drizzle",
  53: "drizzle", 55: "heavy drizzle", 56: "freezing drizzle", 57: "freezing drizzle", 61: "light rain", 63: "rain",
  65: "heavy rain", 66: "freezing rain", 67: "freezing rain", 71: "light snow", 73: "snow", 75: "heavy snow",
  77: "snow grains", 80: "rain showers", 81: "rain showers", 82: "violent rain showers", 85: "snow showers",
  86: "heavy snow showers", 95: "thunderstorm", 96: "thunderstorm with hail", 99: "thunderstorm with hail",
};

export async function getWeather(place: string) {
  const get = async (url: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`Weather service answered ${res.status}`);
    return res.json();
  };
  const name = place.split(",")[0].trim();
  const geo = await get(`https://geocoding-api.open-meteo.com/v1/search?count=1&name=${encodeURIComponent(name)}`);
  const spot = geo.results?.[0];
  if (!spot) throw new Error(`No place found called "${place}".`);
  const f = await get(`https://api.open-meteo.com/v1/forecast?latitude=${spot.latitude}&longitude=${spot.longitude}` +
    "&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code" +
    "&hourly=temperature_2m,weather_code&forecast_hours=12&temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto");
  return {
    current: {
      temp: Math.round(f.current.temperature_2m),
      feels_like: Math.round(f.current.apparent_temperature),
      humidity: f.current.relative_humidity_2m,
      description: SKY[f.current.weather_code] ?? "",
      wind_mph: Math.round(f.current.wind_speed_10m),
      location: spot.name as string,
    },
    forecast: [3, 6, 9, 11].map((i) => ({
      time: String(f.hourly.time[i]).slice(11, 16),
      temp: Math.round(f.hourly.temperature_2m[i]),
      description: SKY[f.hourly.weather_code[i]] ?? "",
    })),
  };
}
