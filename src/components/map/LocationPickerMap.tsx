"use client";

import React, { useEffect, useState, useMemo, useCallback } from "react";
import { MapContainer, TileLayer, Marker, useMapEvents, useMap } from "react-leaflet";
import L from "leaflet";
import { MapPin, Navigation, CheckCircle2, AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";

// Custom high-visibility SVG pin to prevent missing asset 404s in Next.js
const customPinIcon = L.divIcon({
  className: "custom-leaflet-marker",
  html: `
    <div style="position: relative; width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;">
      <span style="position: absolute; width: 28px; height: 28px; border-radius: 9999px; background-color: rgba(225, 29, 72, 0.3); animation: ping 1.5s cubic-bezier(0, 0, 0.2, 1) infinite;"></span>
      <div style="width: 28px; height: 28px; border-radius: 9999px; background: linear-gradient(135deg, #e11d48, #be123c); border: 2.5px solid white; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.3); display: flex; align-items: center; justify-content: center; color: white;">
        <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>
      </div>
    </div>
  `,
  iconSize: [32, 32],
  iconAnchor: [16, 30],
});

interface MapClickHandlerProps {
  onLocationSelected: (lat: number, lng: number) => void;
}

function MapClickHandler({ onLocationSelected }: MapClickHandlerProps) {
  useMapEvents({
    click(e) {
      onLocationSelected(e.latlng.lat, e.latlng.lng);
    },
  });
  return null;
}

function RecenterMap({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap();
  useEffect(() => {
    map.setView([lat, lng], map.getZoom(), { animate: true });
  }, [lat, lng, map]);
  return null;
}

export interface LocationPickerMapProps {
  initialLat?: number;
  initialLng?: number;
  onChange: (lat: number, lng: number) => void;
  error?: string;
  label?: string;
  description?: string;
  privacyHint?: string;
}

export default function LocationPickerMap({
  initialLat,
  initialLng,
  onChange,
  error,
  label = "Donor Coverage Location",
  description = "Click on the map or drag the pin to set where you are available to respond to emergencies.",
  privacyHint = "We use this location to match you with nearby requests. Your exact location stays private.",
}: LocationPickerMapProps) {
  const defaultCenter = { lat: 23.8103, lng: 90.4125 }; // Central Dhaka
  const isValidCoord = (lat?: number, lng?: number): lat is number =>
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= 20 &&
    lat <= 27 &&
    lng >= 88 &&
    lng <= 93;

  // The parent owns the coordinate selected by tap, drag, GPS or hospital lookup.
  const selectedPosition = isValidCoord(initialLat, initialLng)
    ? { lat: Math.round(initialLat * 10000) / 10000, lng: Math.round(initialLng! * 10000) / 10000 }
    : null;
  const [geoLocating, setGeoLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);

  const handleSelectLocation = useCallback(
    (lat: number, lng: number) => {
      const roundedLat = Math.round(lat * 10000) / 10000;
      const roundedLng = Math.round(lng * 10000) / 10000;
      onChange(roundedLat, roundedLng);
      setGeoError(null);
    },
    [onChange]
  );

  const handleUseCurrentLocation = () => {
    if (!navigator.geolocation) {
      setGeoError("Geolocation is not supported by your browser.");
      return;
    }

    setGeoLocating(true);
    setGeoError(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setGeoLocating(false);
        const { latitude, longitude } = position.coords;
        if (latitude < 20 || latitude > 27 || longitude < 88 || longitude > 93) {
          setGeoError(
            "Your detected location is outside Bangladesh. Please pick a location within Dhaka manually."
          );
          return;
        }
        handleSelectLocation(latitude, longitude);
      },
      (err) => {
        setGeoLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setGeoError("Location permission denied. Please click on the map to set your location.");
        } else {
          setGeoError("Unable to retrieve location. Please click on the map.");
        }
      },
      { timeout: 10000, enableHighAccuracy: true }
    );
  };

  const markerPosition = selectedPosition || defaultCenter;

  const eventHandlers = useMemo(
    () => ({
      dragend(e: any) {
        const marker = e.target;
        if (marker != null) {
          const latlng = marker.getLatLng();
          handleSelectLocation(latlng.lat, latlng.lng);
        }
      },
    }),
    [handleSelectLocation]
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <label className="text-sm font-semibold text-white flex items-center gap-1.5">
          <MapPin className="w-4 h-4 text-brand-500" />
          <span>{label} <span className="text-brand-500">*</span></span>
        </label>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleUseCurrentLocation}
          disabled={geoLocating}
          className="text-xs gap-1.5 h-8 py-0 border-neutral-700 hover:bg-neutral-900 text-neutral-200"
        >
          <Navigation className={`w-3.5 h-3.5 text-brand-500 ${geoLocating ? "animate-spin" : ""}`} />
          {geoLocating ? "Detecting GPS..." : "Use My Current Location"}
        </Button>
      </div>

      <p className="text-xs text-neutral-400">
        {description}
      </p>

      {geoError && (
        <div className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-500/30 text-xs text-amber-300 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>{geoError}</span>
        </div>
      )}

      {/* Map Container */}
      <div className={`relative h-64 sm:h-72 w-full rounded-xl overflow-hidden border ${error ? "border-red-500/80 ring-2 ring-red-500/20" : "border-neutral-800 shadow-inner"}`}>
        <MapContainer
          center={[markerPosition.lat, markerPosition.lng]}
          zoom={12}
          scrollWheelZoom={false}
          style={{ height: "100%", width: "100%", zIndex: 10 }}
        >
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
          <MapClickHandler onLocationSelected={handleSelectLocation} />
          {selectedPosition && (
            <>
              <Marker
                draggable={true}
                eventHandlers={eventHandlers}
                position={[selectedPosition.lat, selectedPosition.lng]}
                icon={customPinIcon}
              />
              <RecenterMap lat={selectedPosition.lat} lng={selectedPosition.lng} />
            </>
          )}
        </MapContainer>

        {!selectedPosition && (
          <div className="absolute inset-0 bg-black/25 pointer-events-none z-20 flex items-center justify-center p-4">
            <div className="bg-black/90 backdrop-blur-sm px-4 py-2 rounded-lg shadow-lg border border-neutral-700 text-xs font-semibold text-white text-center">
              📍 Click anywhere on the map to place your pin
            </div>
          </div>
        )}
      </div>

      {/* Selected Confirmation */}
      {selectedPosition ? (
        <div className="flex items-center gap-2 text-xs font-medium text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 rounded-lg p-2.5">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>
            Location selected: <strong>{selectedPosition.lat.toFixed(4)}°N, {selectedPosition.lng.toFixed(4)}°E</strong>.
            <span className="text-emerald-400/90 font-normal ml-1">
              {privacyHint}
            </span>
          </span>
        </div>
      ) : (
        error && <p className="text-xs text-red-400 font-medium">{error}</p>
      )}
    </div>
  );
}
