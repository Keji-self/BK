---
title: "（示例）STM32 定时器配置与中断周期推导"
date: 2026-12-05
draft: false
slug: "stm32-timer"
math: true
tags:
  - 嵌入式
  - STM32
categories:
  - 嵌入式
cover: "/images/article-timer.jpg"
images: ["/images/article-timer.jpg"]
summary: "整理定时器的预分频、自动重装载与中断周期公式，并给出常见配置的选择顺序。"
description: "整理定时器的预分频、自动重装载与中断周期公式，并给出常见配置的选择顺序。"
---

> 示例内容 · 待替换。公式部分是通用教科书知识，不涉及任何公司项目或内部数据。

## 核心公式

**定时中断时间**：

$$
T = \frac{(PSC + 1) \times (ARR + 1)}{TIMx\_CLK}
$$

| 参数 | 含义 |
|------|------|
| **PSC** | 预分频系数（写入寄存器的值） |
| **ARR** | 自动重装载值（写入寄存器的值） |
| **TIMx_CLK** | 定时器工作时钟频率，单位 Hz |
| **T** | 定时时间，单位秒（s） |

若需毫秒表示，则乘以 1000：$T_{ms} = T \times 1000$。

## 计数频率

计数器实际计数频率：

$$
CNT\_CLK = \frac{TIMx\_CLK}{PSC + 1}
$$

即定时器计数器每秒计数的次数。

## 中断周期推导

计数器从 0 数到 ARR（等于 ARR 时触发更新中断），计数个数为 `ARR + 1` 次，因此：

$$
T_{中断} = \frac{ARR + 1}{CNT\_CLK} = \frac{(ARR + 1) \times (PSC + 1)}{TIMx\_CLK}
$$

与核心公式一致。

## 关键理解

1. **分频系数 = PSC + 1**，不是 PSC 本身。寄存器值从 0 开始，实际分频 = 寄存器值 + 1。
2. 计数到 ARR 触发更新中断，计数器从 0 → ARR 共 `ARR + 1` 次计数。
3. 时钟频率越高、PSC / ARR 越大，定时时间越长。

## 如何选择 PSC 和 ARR

PSC 与 ARR 均为 16 位（最大值 65535）。按目标时间倒推：先定一个分频，再解算重装载值。

**示例**：$TIMx\_CLK = 72MHz$，需要 1ms 定时：

$$
0.001 = \frac{(PSC+1) \times (ARR+1)}{72 \times 10^6}
$$

$$
(PSC+1) \times (ARR+1) = 72000
$$

取 PSC = 71（分频 72），ARR = 999（计数 1000 次）：

$$
T = \frac{72 \times 1000}{72 \times 10^6} = 0.001s = 1ms
$$

<!-- TODO(真实内容): 换成自己实际用过的定时器配置案例 -->