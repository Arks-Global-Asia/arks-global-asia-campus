import React from "react";
import { groupByClassDay } from "../shared/classroom.js";

export default function ClassroomDayFilter({ items, value, onChange }) {
  return (
    <label className="class-day-filter">
      <span>Class day</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="all">All days</option>
        {groupByClassDay(items).map(([day]) => (
          <option key={day} value={day}>Day {day}</option>
        ))}
      </select>
    </label>
  );
}
