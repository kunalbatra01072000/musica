import { BUTTON_HEIGHT, splitButtonStyle } from '../ui/buttonLayout';

describe('splitButtonStyle', () => {
  it('sends flex to the outer view so row buttons share the row equally', () => {
    const { outer, inner } = splitButtonStyle({ flex: 1 });
    expect(outer).toEqual({ flexGrow: 1, flexShrink: 1, flexBasis: 0, minHeight: BUTTON_HEIGHT });
    expect(inner).toEqual({});
  });

  it('keeps a min height so a flex button in a column never collapses to nothing', () => {
    const { outer } = splitButtonStyle([{ flex: 2 }, { height: 52 }]);
    expect(outer?.minHeight).toBe(52);
    expect(outer?.flexGrow).toBe(2);
  });

  it('moves placement but keeps looks on the inner view', () => {
    const { outer, inner } = splitButtonStyle({
      alignSelf: 'stretch',
      marginTop: 8,
      backgroundColor: '#fff',
      paddingHorizontal: 30,
    });
    expect(outer).toEqual({ alignSelf: 'stretch', marginTop: 8 });
    expect(inner).toEqual({ backgroundColor: '#fff', paddingHorizontal: 30 });
  });

  it('leaves the outer view alone when there is nothing to place', () => {
    expect(splitButtonStyle(undefined).outer).toBeUndefined();
    expect(splitButtonStyle({ opacity: 0.5 }).outer).toBeUndefined();
  });
});
