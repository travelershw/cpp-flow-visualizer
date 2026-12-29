export const SAMPLES = [
  {
    id: 'stats',
    label: 'C++ · 成绩统计',
    lang: 'cpp',
    filename: 'scores.cpp',
    code: `#include <iostream>
#include <vector>
using namespace std;

int main() {
    vector<int> scores = {88, 92, 79, 95, 67};
    int total = 0;
    for (int x : scores) {
        if (x < 60) continue;
        total += x;
    }
    if (total >= 400) {
        cout << "A" << endl;
    } else {
        cout << "B" << endl;
    }
    return 0;
}

double average(const vector<int>& scores) {
    if (scores.empty()) return 0.0;
    int sum = 0;
    for (int x : scores) {
        if (x < 0) continue;
        sum += x;
    }
    return static_cast<double>(sum) / scores.size();
}
`,
  },
  {
    id: 'binary_search',
    label: 'C · 二分查找',
    lang: 'c',
    filename: 'binary_search.c',
    code: `#include <stdio.h>

int binary_search(const int *a, int n, int target) {
    int lo = 0;
    int hi = n - 1;
    while (lo <= hi) {
        int mid = lo + (hi - lo) / 2;
        if (a[mid] == target) {
            return mid;
        } else if (a[mid] < target) {
            lo = mid + 1;
        } else {
            hi = mid - 1;
        }
    }
    return -1;
}

int main(void) {
    int a[5] = {1, 3, 5, 7, 9};
    printf("%d\\n", binary_search(a, 5, 7));
    return 0;
}
`,
  },
  {
    id: 'bubble_sort',
    label: 'C++ · 冒泡排序',
    lang: 'cpp',
    filename: 'bubble_sort.cpp',
    code: `#include <iostream>
#include <vector>
using namespace std;

void bubbleSort(vector<int>& a) {
    int n = static_cast<int>(a.size());
    for (int i = 0; i < n - 1; i++) {
        bool swapped = false;
        for (int j = 0; j < n - 1 - i; j++) {
            if (a[j] > a[j + 1]) {
                swap(a[j], a[j + 1]);
                swapped = true;
            }
        }
        if (!swapped) break;
    }
}

int main() {
    vector<int> data = {5, 2, 9, 1, 7};
    bubbleSort(data);
    for (int x : data) cout << x << " ";
    return 0;
}
`,
  },
  {
    id: 'switch_grade',
    label: 'C++ · switch 分支',
    lang: 'cpp',
    filename: 'grade.cpp',
    code: `#include <iostream>
using namespace std;

const char* grade(int score) {
    switch (score / 10) {
        case 10:
        case 9:
            return "A";
        case 8:
            return "B";
        case 7:
        case 6:
            return "C";
        default:
            return "D";
    }
}

int main() {
    int score;
    cin >> score;
    cout << grade(score) << endl;
    return 0;
}
`,
  },
  {
    id: 'factorial',
    label: 'C · 递归阶乘',
    lang: 'c',
    filename: 'factorial.c',
    code: `#include <stdio.h>

long long factorial(int n) {
    if (n <= 1) return 1;
    return (long long)n * factorial(n - 1);
}

int main(void) {
    int n;
    if (scanf("%d", &n) != 1) return 1;
    printf("%lld\\n", factorial(n));
    return 0;
}
`,
  },
  {
    id: 'errors',
    label: 'C++ · 错误示例（赋值/未声明）',
    lang: 'cpp',
    filename: 'buggy.cpp',
    code: `#include <iostream>
using namespace std;

int check(int n) {
    int total = 0;
    for (int i = 0; i < n; i++) {
        if (i = 5) {              // 赋值，不是比较
            total += use_me;      // use_me 没有声明
        }
    }
    return total;
    total = 0;                    // 永远不会执行
}
`,
  },
  {
    id: 'syntax_error',
    label: 'C++ · 语法错误示例',
    lang: 'cpp',
    filename: 'syntax_error.cpp',
    code: `#include <iostream>
using namespace std;

int main() {
    int sum = 0;
    for (int i = 0; i < 5; i++) {
        sum += i
    }
    cout << sum << endl;
    return 0;
}
`,
  },
];

export const DEFAULT_SAMPLE_ID = 'stats';
