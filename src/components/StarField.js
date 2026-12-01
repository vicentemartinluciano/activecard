import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

const STARS = [
  [10, 12, 1],
  [26, 8, 1],
  [44, 16, 1.5],
  [68, 10, 1],
  [86, 19, 1],
  [18, 34, 1],
  [54, 29, 1],
  [79, 39, 1.5],
  [12, 58, 1],
  [37, 52, 1],
  [65, 61, 1],
  [88, 56, 1],
  [24, 78, 1],
  [51, 71, 1],
  [72, 82, 1.5],
  [92, 74, 1],
];

// [left%, top%, sizePx, opacity, bright]
// Mantiene 0%–12% libre para no superponerse con la barra superior ni el contador.
const STUDY_STARS = [
  [5, 14, 1.5, 0.56, false],
  [12, 22, 1, 0.36, false],
  [18, 15, 2, 0.82, true],
  [26, 27, 1, 0.34, false],
  [34, 14, 1.5, 0.52, false],
  [43, 24, 1, 0.38, false],
  [51, 16, 1.5, 0.6, false],
  [61, 28, 1, 0.32, false],
  [69, 13, 2, 0.8, true],
  [77, 21, 1.5, 0.54, false],
  [85, 15, 1, 0.36, false],
  [93, 24, 2, 0.78, true],
  [4, 37, 1, 0.34, false],
  [10, 48, 1.5, 0.58, false],
  [17, 40, 1, 0.4, false],
  [24, 54, 2, 0.8, true],
  [32, 36, 1, 0.3, false],
  [40, 46, 1.5, 0.52, false],
  [48, 58, 1, 0.34, false],
  [57, 38, 1.5, 0.56, false],
  [65, 50, 1, 0.36, false],
  [74, 42, 2, 0.84, true],
  [82, 55, 1.5, 0.54, false],
  [90, 39, 1, 0.34, false],
  [96, 59, 1.5, 0.5, false],
  [6, 69, 1.5, 0.55, false],
  [13, 83, 2, 0.85, true],
  [20, 74, 1, 0.36, false],
  [29, 90, 1.5, 0.52, false],
  [37, 68, 1, 0.32, false],
  [46, 81, 2, 0.84, true],
  [54, 72, 1.5, 0.54, false],
  [63, 93, 1, 0.34, false],
  [71, 79, 2, 0.82, true],
  [79, 89, 1.5, 0.58, false],
  [87, 68, 1, 0.38, false],
  [92, 85, 2, 0.8, true],
  [4, 94, 1, 0.34, false],
];

/** Fondo estelar estático y sutil; sin timers ni animaciones en segundo plano. */
export default function StarField({ variant = "default" }) {
  const isStudy = variant === "study";
  const stars = useMemo(() => (isStudy ? STUDY_STARS : STARS), [isStudy]);

  if (isStudy) {
    return (
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.studyBase]}>
        {stars.map(([left, top, size, opacity, bright], index) => (
          <View
            key={index}
            style={[
              styles.studyStar,
              bright && styles.studyStarBright,
              {
                left: `${left}%`,
                top: `${top}%`,
                width: size,
                height: size,
                opacity,
              },
            ]}
          />
        ))}
      </View>
    );
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={styles.halo} />
      {stars.map(([left, top, size], index) => (
        <View
          key={index}
          style={[styles.star, { left: `${left}%`, top: `${top}%`, width: size, height: size }]}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  halo: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: "rgba(13,20,35,0.05)",
  },
  star: {
    position: "absolute",
    borderRadius: 2,
    backgroundColor: "rgba(170,185,215,0.28)",
  },
  studyBase: {
    backgroundColor: "#020306",
    overflow: "hidden",
  },
  studyStar: {
    position: "absolute",
    borderRadius: 4,
    backgroundColor: "#DCE7FF",
  },
  studyStarBright: {
    backgroundColor: "#F2F6FF",
  },
});
