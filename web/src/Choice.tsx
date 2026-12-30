import { useId } from "react";
import type { ComponentType } from "react";

/** One option out of a few; the mark slides to the chosen one. */
export function Choice<T extends string>({
  legend,
  hint,
  options,
  value,
  columns = options.length,
  onChange,
}: {
  legend: string;
  hint?: string;
  options: readonly {
    id: T;
    name: string;
    icon?: ComponentType<{ size: number; "aria-hidden": "true" }>;
  }[];
  value: T;
  columns?: number;
  onChange: (id: T) => void;
}) {
  const name = useId(),
    at = options.findIndex((o) => o.id === value);
  return (
    <fieldset className="choice" aria-describedby={hint && `${name}-hint`}>
      <legend>{legend}</legend>
      <div
        className="segmented"
        style={
          {
            "--columns": columns,
            "--x": at % columns,
            "--y": Math.floor(at / columns),
          } as React.CSSProperties
        }
      >
        <i aria-hidden="true" />
        {options.map(({ id, name: text, icon: Icon }) => (
          <label key={id}>
            <input
              type="radio"
              name={name}
              checked={id === value}
              onChange={() => onChange(id)}
            />
            {Icon && <Icon size={20} aria-hidden="true" />}
            {text}
          </label>
        ))}
      </div>
      {hint && (
        <p className="hint" id={`${name}-hint`}>
          {hint}
        </p>
      )}
    </fieldset>
  );
}
