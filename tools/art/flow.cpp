// Original silent Gyert motion studies. Compile with -O3 and pipe raw rgb24
// 540x960, 24 fps into an H.264 encoder. Argument 1 = Orbit, 2 = Dunes.
#include <cmath>
#include <algorithm>
#include <cstdio>
#include <cstdlib>
using namespace std;
struct C {float r,g,b;};
constexpr int w=540,h=960;
constexpr double tau=6.28318530718;
C film[h*w],sky[h*w];
unsigned char out[h*w*3];
void add(int x,int y,C c,float a){
 if(x<0||x>=w||y<0||y>=h)return;
 auto &p=film[x+y*w];p.r+=c.r*a;p.g+=c.g*a;p.b+=c.b*a;
}
void dot(float x,float y,C c,float a){
 int i=floor(x),j=floor(y);
 float u=x-i,v=y-j;
 add(i,j,c,a*(1-u)*(1-v));add(i+1,j,c,a*u*(1-v));add(i,j+1,c,a*(1-u)*v);add(i+1,j+1,c,a*u*v);
}
float sq(float k){return k*k;}
int main(int argc,char**argv){
 bool blue=argc<2||atoi(argv[1])==1;
 for(int y=0;y<h;y++)for(int x=0;x<w;x++){
  float u=(x-270)/270.f,v=(y-410)/270.f;
  float a=exp(-sq(u+.44)-sq(v+.4)),b=exp(-sq(u-.74)-sq(v-.65));
  sky[y*w+x]=blue? C{3+19*b,9+37*a,26+56*a+44*b}:C{20+58*a+42*b,6+17*a,30+16*a+45*b};
 }
 for(int f=0;f<192;f++){
  double t=tau*f/192;
  copy(sky,sky+w*h,film);
  for(int j=0;j<175;j++){
   double v=j/174.,b=v*tau;
   double phase=b+.55*sin(2*b-t);
   for(int i=0;i<2300;i++){
    double u=i/2300.,a=tau*u;
    double x,y,z;
    if(blue){
     double r=165+51*cos(3*a+phase+t)+28*sin(2*a-t);
     x=r*cos(a);y=r*sin(a);z=96*sin(3*a+phase+t)+31*sin(a*2+t);
     double p=.53+.4*sin(t),q=.36*cos(t);
     double yy=y*cos(p)-z*sin(p); z=z*cos(p)+y*sin(p);y=yy;
     double xx=x*cos(q)-z*sin(q);z=x*sin(q)+z*cos(q);x=xx;
     x=270+x*900/(900-z);
     y=410+y*1070/(900-z);
    }else{
     x=-50+u*640;
     y=390+(v-.5)*410+107*sin(a*.9+t+v*2.7)+52*sin(a*1.6-t+v*3.1)+62*cos(2*b+a+.4*cos(t));
     z=122*cos(a*1.4+b-t);
    }
    float br=.048+.49*pow(.5+.5*cos(5*a+2*b-2*t),14);
    float mix=.5+.5*sin(a+b+t);
    C c=blue?C{.05f+.43f*mix,1.04f-.83f*mix,1.35f}:C{1.25f,.19f+.62f*mix,.17f+.57f*(1-mix)};
    dot(x,y,c,br*(.7+z/380));
    if((i*97+j*7)%211==0)dot(x,y,C{1,1,1},2.1);
   }
  }
  srand(88);
  for(int i=0;i<850;i++){
    float a=rand()%w,b=rand()%h,v=(rand()%100)*.01f;
    dot(a+v*10*cos(t+v*8),b+v*19*sin(t+v*5),{.7,1,1},(.05+v*v)*(.5+.5*sin(t+v*11)));
  }
  for(int i=0;i<w*h;i++){
    auto p=film[i],bg=sky[i];
    auto color=[](float v,float base){return min(255.f,base+(255-base)*(v/(.85f+v)));};
    out[3*i]=color(p.r-bg.r,bg.r);out[3*i+1]=color(p.g-bg.g,bg.g);out[3*i+2]=color(p.b-bg.b,bg.b);
  }
  fwrite(out,1,sizeof(out),stdout);
 }
}
