"use client";
import { MapContainer, TileLayer, CircleMarker, Tooltip } from "react-leaflet";
import "leaflet/dist/leaflet.css";
import { useState } from "react";

export default function Coverage({
  cells,
}: {
  cells: Record<string, number | string | boolean | null>[];
}) {
  const [layer, setLayer] = useState("donors");
  const points = cells.filter((c) => c[layer]);
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        {["donors", "requests"].map((k) => (
          <button
            key={k}
            className={
              "rounded-lg px-3 py-2 capitalize " +
              (k === layer ? "bg-rose-700" : "bg-neutral-800")
            }
            aria-pressed={k === layer}
            onClick={() => setLayer(k)}
          >
            {k}
          </button>
        ))}
      </div>
      {!points.length && (
        <p>No cells meet the privacy threshold for this layer.</p>
      )}
      <MapContainer
        center={[23.7, 90.4]}
        zoom={7}
        maxZoom={10}
        scrollWheelZoom={false}
        className="h-96 rounded-xl z-0"
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {points.map((c, i) => (
          <CircleMarker
            key={layer + i}
            center={[Number(c.lat), Number(c.lng)]}
            radius={Math.min(36, 5 + Math.sqrt(Number(c[layer])) * 3)}
            pathOptions={{
              color: layer === "donors" ? "#047857" : "#be123c",
              fillOpacity: 0.65,
            }}
          >
            <Tooltip>
              {String(c[layer])} {layer}
            </Tooltip>
          </CircleMarker>
        ))}
      </MapContainer>
    </div>
  );
}
