import type { KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { ContainedDropdown } from './ContainedDropdown';
import type { BambooHairbrushEngraving, BambooHairbrushOrientation, BambooHairbrushPlacement } from './BambooHairbrushTypes';

interface BambooHairbrushEngravingControlsProps {
  active: boolean;
  isOpen: boolean;
  engraving: BambooHairbrushEngraving;
  onOpenChange: (open: boolean) => void;
  onEngravingChange: (engraving: BambooHairbrushEngraving) => void;
  onAdjustingChange: (adjusting: boolean) => void;
}

const PLACEMENTS: ReadonlyArray<{ value: BambooHairbrushPlacement; label: string }> = [
  { value: 'front-handle', label: 'Front handle' },
  { value: 'back-handle', label: 'Back handle' },
  { value: 'brush-head', label: 'Brush head' },
];

const FONT_FAMILIES = ['Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New'] as const;

export function BambooHairbrushEngravingControls({
  active,
  isOpen,
  engraving,
  onOpenChange,
  onEngravingChange,
  onAdjustingChange,
}: BambooHairbrushEngravingControlsProps) {
  const updateRange = (key: 'fontSize' | 'horizontal' | 'vertical', value: number) => {
    onEngravingChange({ ...engraving, [key]: value });
  };

  const setAdjustingFromKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) {
      onAdjustingChange(true);
    }
  };

  return (
    <div className="bamboo-hairbrush-engraving-controls">
      <button
        type="button"
        className="bamboo-hairbrush-engraving-controls__toggle"
        onClick={() => onOpenChange(!isOpen)}
        disabled={!active}
        aria-expanded={isOpen}
        aria-controls="bamboo-hairbrush-engraving-panel"
      >
        <span>{isOpen ? 'Engraving options' : 'Customize engraving'}</span>
      </button>

      {isOpen && (
        <section className="bamboo-hairbrush-engraving-controls__panel" id="bamboo-hairbrush-engraving-panel" aria-label="Customize bamboo hairbrush engraving">
          <div className="bamboo-hairbrush-engraving-controls__panel-heading">
            <span className="text-xs font-semibold text-[#536F79]">Live engraving preview</span>
            <button
              type="button"
              className="bamboo-hairbrush-engraving-controls__close"
              onClick={() => onOpenChange(false)}
              disabled={!active}
              aria-label="Close engraving customization"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>

          <label className="bamboo-hairbrush-engraving-controls__field">
            <span>Engraving text</span>
            <input
              type="text"
              maxLength={28}
              value={engraving.text}
              onChange={(event) => onEngravingChange({ ...engraving, text: event.currentTarget.value })}
              disabled={!active}
              placeholder="Add up to 28 characters"
              aria-label="Bamboo hairbrush engraving text, up to 28 characters"
            />
            <small>{engraving.text.length}/28 characters</small>
          </label>

          <fieldset className="bamboo-hairbrush-engraving-controls__orientation" disabled={!active}>
            <legend>Text orientation</legend>
            <div role="group" aria-label="Engraving text orientation">
              {(['portrait', 'landscape'] as const).map((orientation: BambooHairbrushOrientation) => (
                <button
                  key={orientation}
                  type="button"
                  className={engraving.orientation === orientation ? 'is-active' : ''}
                  aria-pressed={engraving.orientation === orientation}
                  onClick={() => onEngravingChange({ ...engraving, orientation })}
                >
                  {orientation === 'portrait' ? 'Portrait' : 'Landscape'}
                </button>
              ))}
            </div>
          </fieldset>

          <div className="bamboo-hairbrush-engraving-controls__select-row">
            <label className="bamboo-hairbrush-engraving-controls__field">
              <span>Placement</span>
              <ContainedDropdown
                value={engraving.placement}
                onChange={(nextValue) => {
                  const placement = nextValue as BambooHairbrushPlacement;
                  onEngravingChange({
                    ...engraving,
                    placement,
                    fontSize: placement === 'brush-head' ? Math.max(440, engraving.fontSize) : engraving.fontSize,
                  });
                }}
                disabled={!active}
                aria-label="Engraving placement"
                className="h-8 min-h-8 w-full rounded-[7px] border border-[#d8d4ca] bg-white px-2 py-1 text-xs text-[#20211e]"
                options={PLACEMENTS}
              />
            </label>
            <label className="bamboo-hairbrush-engraving-controls__field">
              <span>Font family</span>
              <ContainedDropdown
                value={engraving.fontFamily}
                onChange={(fontFamily) => onEngravingChange({ ...engraving, fontFamily })}
                disabled={!active}
                aria-label="Engraving font family"
                className="h-8 min-h-8 w-full rounded-[7px] border border-[#d8d4ca] bg-white px-2 py-1 text-xs text-[#20211e]"
                options={FONT_FAMILIES.map((font) => ({ value: font, label: font }))}
              />
            </label>
          </div>

          <div className="bamboo-hairbrush-engraving-controls__bold-row">
            <button
              type="button"
              className={`bamboo-hairbrush-engraving-controls__bold${engraving.bold ? ' is-active' : ''}`}
              aria-pressed={engraving.bold}
              onClick={() => onEngravingChange({ ...engraving, bold: !engraving.bold })}
              disabled={!active}
            >
              <strong aria-hidden="true">B</strong><span>Bold</span>
            </button>
          </div>

          <label className="bamboo-hairbrush-engraving-controls__range">
            <span>Font size</span>
            <input
              type="range"
              min={engraving.placement === 'brush-head' ? 440 : 20}
              max={600}
              step={2}
              value={engraving.fontSize}
              onChange={(event) => updateRange('fontSize', Number(event.currentTarget.value))}
              onPointerDown={() => onAdjustingChange(true)}
              onPointerUp={() => onAdjustingChange(false)}
              onPointerCancel={() => onAdjustingChange(false)}
              onKeyDown={setAdjustingFromKey}
              onKeyUp={() => onAdjustingChange(false)}
              onBlur={() => onAdjustingChange(false)}
              disabled={!active}
              aria-label={`Engraving font size, minimum ${engraving.placement === 'brush-head' ? 440 : 20} pixels`}
            />
            <output>{engraving.fontSize} px</output>
          </label>
          <label className="bamboo-hairbrush-engraving-controls__range">
            <span>Left / right position</span>
            <input
              type="range"
              min={-50}
              max={50}
              step={1}
              value={engraving.horizontal}
              onChange={(event) => updateRange('horizontal', Number(event.currentTarget.value))}
              onPointerDown={() => onAdjustingChange(true)}
              onPointerUp={() => onAdjustingChange(false)}
              onPointerCancel={() => onAdjustingChange(false)}
              onKeyDown={setAdjustingFromKey}
              onKeyUp={() => onAdjustingChange(false)}
              onBlur={() => onAdjustingChange(false)}
              disabled={!active}
              aria-label="Move engraving left or right"
            />
            <output>{engraving.horizontal}</output>
          </label>
          <label className="bamboo-hairbrush-engraving-controls__range">
            <span>Up / down position</span>
            <input
              type="range"
              min={-50}
              max={50}
              step={1}
              value={engraving.vertical}
              onChange={(event) => updateRange('vertical', Number(event.currentTarget.value))}
              onPointerDown={() => onAdjustingChange(true)}
              onPointerUp={() => onAdjustingChange(false)}
              onPointerCancel={() => onAdjustingChange(false)}
              onKeyDown={setAdjustingFromKey}
              onKeyUp={() => onAdjustingChange(false)}
              onBlur={() => onAdjustingChange(false)}
              disabled={!active}
              aria-label="Move engraving up or down"
            />
            <output>{engraving.vertical}</output>
          </label>
        </section>
      )}
    </div>
  );
}
