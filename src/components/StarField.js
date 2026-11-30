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

// [left%, top%, sizePx, opacity, glow]
const STUDY_STARS = [
  [4, 7, 1, 0.34, false],
  [9, 15, 1.5, 0.56, false],
  [14, 5, 1, 0.32, false],
  [19, 23, 2, 0.84, true],
  [24, 11, 1, 0.38, false],
  [30, 18, 1.5, 0.54, false],
  [35, 6, 1, 0.3, false],
  [41, 26, 1, 0.4, false],
  [46, 13, 2, 0.82, true],
  [52, 8, 1, 0.35, false],
  [58, 21, 1.5, 0.6, false],
  [63, 10, 1, 0.32, false],
  [69, 28, 1, 0.42, false],
  [74, 6, 2.5, 0.9, true],
  [79, 17, 1.5, 0.52, false],
  [85, 11, 1, 0.36, false],
  [91, 22, 2, 0.8, true],
  [95, 9, 1, 0.34, false],
  [6, 36, 1.5, 0.55, false],
  [12, 47, 1, 0.35, false],
  [17, 39, 1, 0.42, false],
  [22, 53, 1.5, 0.58, false],
  [28, 34, 1, 0.3, false],
  [33, 45, 2, 0.78, true],
  [39, 57, 1, 0.36, false],
  [45, 41, 1.5, 0.52, false],
  [50, 50, 1, 0.32, false],
  [56, 35, 1, 0.4, false],
  [62, 48, 1.5, 0.62, false],
  [67, 38, 1, 0.34, false],
  [73, 55, 2, 0.82, true],
  [80, 43, 1, 0.38, false],
  [86, 52, 1.5, 0.58, false],
  [93, 37, 1, 0.34, false],
  [96, 58, 1.5, 0.5, false],
  [5, 68, 1, 0.36, false],
  [11, 82, 2, 0.86, true],
  [16, 72, 1.5, 0.54, false],
  [21, 91, 1, 0.34, false],
  [27, 66, 1, 0.38, false],
  [32, 79, 1.5, 0.64, false],
  [38, 88, 1, 0.32, false],
  [44, 71, 2.5, 0.92, true],
  [49, 84, 1, 0.36, false],
  [55, 75, 1.5, 0.52, false],
  [61, 92, 1, 0.34, false],
  [66, 68, 1, 0.4, false],
  [71, 81, 2, 0.84, true],
  [77, 73, 1.5, 0.56, false],
  [83, 89, 1, 0.34, false],
  [88, 67, 1.5, 0.6, false],
  [91, 84, 2, 0.8, true],
  [95, 76, 1, 0.36, false],
  [3, 93, 1.5, 0.52, false],
];

/** Fondo estelar estático y sutil; sin timers ni animaciones en segundo plano. */
export default function StarField({ variant = "default" }) {
  const isStudy = variant === "study";
  const stars = useMemo(() => (isStudy ? STUDY_STARS : STARS), [isStudy]);

  if (isStudy) {
    return (
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.studyBase]}>
        <View style={styles.studyNebulaTop} />
        <View style={styles.studyNebulaBottom} />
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
  studyNebulaTop: {
    position: "absolute",
    top: "-18%",
    right: "-12%",
    width: "68%",
    height: "52%",
    borderRadius: 999,
    backgroundColor: "rgba(24,42,96,0.14)",
  },
  studyNebulaBottom: {
    position: "absolute",
    bottom: "-20%",
    left: "-14%",
    width: "62%",
    height: "48%",
    borderRadius: 999,
    backgroundColor: "rgba(18,30,72,0.10)",
  },
  studyStar: {
    position: "absolute",
    borderRadius: 4,
    backgroundColor: "#DCE7FF",
  },
  studyStarBright: {
    backgroundColor: "#F1F6FF",
    boxShadow: "0 0 6px rgba(185,208,255,0.65)",
  },
});
