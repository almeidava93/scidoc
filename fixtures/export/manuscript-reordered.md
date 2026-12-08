---
title: Comparing Two Measurement Protocols
author:
  - Mira Chen
  - Rafael Silva
abstract: |
  This fictional study compares two measurement protocols on a four-point calibration series.
  The data illustrate how SciDoc exports citations, equations, figures, tables, and cross-references.
lang: en-US
bibliography: references.bib
---

# Results {#sec-results}

We followed the procedure in [Calibration](#sec-calibration){.cross-reference}.
The individual readings appear in [the comparison figure](#fig-observations){.cross-reference}.
[The summary table](#tbl-summary){.cross-reference} reports the mean readings
using the comparison method in [@silva2023, pp. 12–14; @chen2021].

![Measured values across four calibration targets for Protocol A and Protocol B.](figures/calibration.png){#fig-observations width=80%}

::: {#tbl-summary}
| Protocol | Readings | Mean reading |
| :------- | -------: | -----------: |
| A        |        4 |          2.5 |
| B        |        4 |          2.6 |

: Summary of the calibration readings.
:::

See [Methods](#sec-methods){.cross-reference} for the sampling procedure
and [Results](#sec-results){.cross-reference} for the comparison.

# Methods {#sec-methods}

The calibration follows the sampling procedure described by @chen2021.
Protocol A and Protocol B measure the same four calibration targets.

## Calibration {#sec-calibration}

For each protocol, we calculate the mean of the readings using
[the mean equation](#eq-mean){.cross-reference}.

::: {#eq-mean}
$$
\bar{x} = \frac{1}{n}\sum_{i=1}^{n} x_i
$$
:::

# References {.unnumbered #references}
